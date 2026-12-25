//! deck-sim: AI-only games between any decks, for Deck Lotus's simulation runner.
//!
//! Phase's own tools come close but not all the way: `ai-commander` has no per-game time limit and
//! doesn't say who started, `ai-duel` finds Commander decks by commander name in a feed (so two
//! decks with one commander can't meet) and only plays its built-in 60-card matchups. This binary
//! drives the same library calls they do (see `play` below), for one JSON job at a time.
//!
//!   deck-sim <card-data.json>  < job.json  > events.jsonl
//!
//! Job:    { format, difficulty, threads, timeout_secs,
//!           decks: [{ main: [{ name, count }], commander: [name] }],
//!           games: [{ game, seed, seat, table: [deck index, ...] }] }
//! The table's first deck sits at `seat`, and the others follow it around the table.
//! Events: { event: "ready", decks: [coverage] }, { event: "start", game },
//!         { event: "game", game, outcome, winner, first, turns, ... }, { event: "done" }.
//!         `winner` and `first` (who started) are deck indexes.
//! Nothing in the job is a path or a command.
//!
//! Built inside the Phase workspace by ./Dockerfile, as crates/phase-ai/src/bin/deck_sim.rs.

#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

use std::collections::{HashMap, HashSet};
use std::io::{Read as _, Write as _};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use engine::database::{CardDatabase, ComboTable};
use engine::game::deck_loading::{
    load_and_hydrate_decks, resolve_deck_list, DeckList, DeckPayload, PlayerDeckList,
};
use engine::game::{evaluate_deck_compatibility, DeckCompatibilityRequest};
use engine::types::format::FormatConfig;
use engine::types::game_state::{GameState, WaitingFor};
use engine::types::player::PlayerId;
use phase_ai::auto_play::{driver_step, run_ai_actions_bounded_headless, AiActionsStop};
use phase_ai::config::{create_config_for_players, AiDifficulty, Platform};
use rand::{rngs::StdRng, SeedableRng};
use serde::Deserialize;
use serde_json::{json, Value};

/// The AI's search recurses deeply; Phase's own tools give the game thread the same stack.
const GAME_STACK: usize = 32 << 20;
/// Actions between looks at the clock.
const STEP_ACTIONS: usize = 16;
/// Hard limits on a game, as in `ai-duel`: all its actions, and those within one turn.
const MAX_ACTIONS: usize = 200_000;
const MAX_ACTIONS_PER_TURN: usize = 40_000;

#[derive(Deserialize)]
struct Job {
    format: String,
    difficulty: String,
    threads: usize,
    timeout_secs: u64,
    decks: Vec<Deck>,
    games: Vec<Game>,
}

#[derive(Deserialize)]
struct Deck {
    main: Vec<Entry>,
    #[serde(default)]
    commander: Vec<String>,
}

#[derive(Deserialize)]
struct Entry {
    name: String,
    count: usize,
}

#[derive(Deserialize)]
struct Game {
    game: usize,
    seed: u64,
    seat: usize,
    table: Vec<usize>,
}

fn emit(event: Value) {
    let mut out = std::io::stdout().lock();
    // A closed pipe means the runner is gone, so there is nobody left to play for.
    if writeln!(out, "{event}").and_then(|()| out.flush()).is_err() {
        std::process::exit(1);
    }
}

fn fail(message: impl std::fmt::Display) -> ! {
    emit(json!({ "event": "error", "message": message.to_string() }));
    std::process::exit(2);
}

fn main() {
    let Some(cards) = std::env::args_os().nth(1) else {
        fail("usage: deck-sim <card-data.json> < job.json")
    };
    let mut input = String::new();
    if let Err(error) = std::io::stdin().read_to_string(&mut input) {
        fail(error);
    }
    let job: Job = serde_json::from_str(&input).unwrap_or_else(|e| fail(format!("bad job: {e}")));
    let format = match job.format.as_str() {
        "commander" => FormatConfig::commander(),
        "paupercommander" => FormatConfig::pauper_commander(),
        "duel" => FormatConfig::duel_commander(),
        "brawl" => FormatConfig::historic_brawl(),
        "standardbrawl" => FormatConfig::brawl(),
        "constructed" => FormatConfig::standard(),
        other => fail(format!("unknown format {other}")),
    };
    for game in &job.games {
        let seats = game.table.len();
        let fits = (usize::from(format.min_players)..=usize::from(format.max_players)).contains(&seats);
        if !fits || game.table.iter().any(|&deck| deck >= job.decks.len()) {
            fail(format!("game {} has a table this format can't seat", game.game));
        }
    }

    let started = Instant::now();
    let db = CardDatabase::from_export(std::path::Path::new(&cards))
        .unwrap_or_else(|e| fail(format!("card data: {e}")));
    let lists: Vec<PlayerDeckList> = job.decks.iter().map(deck_list).collect();
    // Other unknown cards are only left out, but there is no Commander game without a commander
    for name in lists.iter().flat_map(|list| &list.commander) {
        if db.get_face_by_name(name).is_none() {
            fail(format!("Phase doesn't know the commander {name}"));
        }
    }
    let coverage: Vec<Value> = lists.iter().map(|list| coverage(&db, list)).collect();
    emit(json!({
        "event": "ready",
        "load_ms": started.elapsed().as_millis() as u64,
        "decks": coverage,
    }));

    let difficulty = AiDifficulty::from_label(&job.difficulty);
    let timeout = Duration::from_secs(job.timeout_secs.max(1));
    // For testing the runner: makes one game panic, to prove the others go on.
    let panic_game: Option<usize> = std::env::var("DECK_SIM_PANIC_GAME")
        .ok()
        .and_then(|v| v.parse().ok());
    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..job.threads.max(1) {
            let worker = || {
                while let Some(game) = job.games.get(next.fetch_add(1, Ordering::Relaxed)) {
                    emit(json!({ "event": "start", "game": game.game }));
                    let begun = Instant::now();
                    let result = catch_unwind(AssertUnwindSafe(|| {
                        if panic_game == Some(game.game) {
                            panic!("DECK_SIM_PANIC_GAME");
                        }
                        play(&db, &format, &lists, game, difficulty, timeout)
                    }));
                    let mut event = result.unwrap_or_else(|_| json!({ "outcome": "crashed" }));
                    event["event"] = json!("game");
                    event["game"] = json!(game.game);
                    event["ms"] = json!(begun.elapsed().as_millis() as u64);
                    emit(event);
                }
            };
            std::thread::Builder::new()
                .stack_size(GAME_STACK)
                .spawn_scoped(scope, worker)
                .unwrap_or_else(|e| fail(format!("no thread: {e}")));
        }
    });
    emit(json!({ "event": "done" }));
}

fn deck_list(deck: &Deck) -> PlayerDeckList {
    PlayerDeckList {
        main_deck: deck
            .main
            .iter()
            .flat_map(|entry| std::iter::repeat_n(entry.name.clone(), entry.count))
            .collect(),
        commander: deck.commander.clone(),
        ..Default::default()
    }
}

/// Which of the deck's cards Phase doesn't know at all (they're left out of the game) and which it
/// knows but doesn't fully implement (they're played with parts missing).
fn coverage(db: &CardDatabase, list: &PlayerDeckList) -> Value {
    let result = evaluate_deck_compatibility(
        db,
        &DeckCompatibilityRequest {
            main_deck: list.main_deck.clone(),
            commander: list.commander.clone(),
            ..Default::default()
        },
    );
    let partial: Vec<String> = result
        .coverage
        .map(|c| c.unsupported_cards.into_iter().map(|card| card.name).collect())
        .unwrap_or_default();
    json!({ "unknown": result.unknown_cards, "partial": partial })
}

impl Game {
    /// The deck in a seat: the table's first deck sits at `seat`, the rest after it.
    fn deck_at(&self, seat: usize) -> usize {
        let n = self.table.len();
        self.table[(seat + n - self.seat % n) % n]
    }
}

fn payload(db: &CardDatabase, lists: &[PlayerDeckList], game: &Game) -> DeckPayload {
    let mut seated = (0..game.table.len()).map(|seat| lists[game.deck_at(seat)].clone());
    let mut next = || seated.next().expect("at least two decks");
    let (player, opponent) = (next(), next());
    let list = DeckList {
        player,
        opponent,
        ai_decks: seated.collect(),
        ..Default::default()
    };
    resolve_deck_list(db, &ComboTable::default(), &list)
}

/// One game, driven as `ai_duel::run_commander_game` drives it. Measurement mode bounds the AI's
/// search by nodes and not by the clock, so a seed plays out the same on any machine.
fn play(
    db: &CardDatabase,
    format: &FormatConfig,
    lists: &[PlayerDeckList],
    game: &Game,
    difficulty: AiDifficulty,
    timeout: Duration,
) -> Value {
    let players = game.table.len() as u8;
    let mut state = GameState::new(format.clone(), players, game.seed);
    load_and_hydrate_decks(&mut state, &payload(db, lists, game), Some(db));
    engine::game::engine::start_game(&mut state);

    let seats: HashSet<PlayerId> = (0..players).map(PlayerId).collect();
    let configs: HashMap<PlayerId, _> = seats
        .iter()
        .map(|&seat| {
            let config = create_config_for_players(difficulty, Platform::Native, players);
            (seat, config.into_measurement(game.seed))
        })
        .collect();
    let mut rng = StdRng::seed_from_u64(game.seed);
    let session = phase_ai::session::AiSession::arc_from_game(&state);

    let begun = Instant::now();
    let (mut actions, mut turn, mut turn_began) = (0usize, 0u32, 0usize);
    let stop = loop {
        if matches!(state.waiting_for, WaitingFor::GameOver { .. }) {
            break None;
        }
        if begun.elapsed() >= timeout {
            break Some("timeout");
        }
        if actions >= MAX_ACTIONS || actions - turn_began >= MAX_ACTIONS_PER_TURN {
            break Some("loop");
        }
        let step = driver_step(run_ai_actions_bounded_headless(
            &mut state,
            &seats,
            &configs,
            &mut rng,
            &session,
            STEP_ACTIONS,
        ));
        actions += step.actions_taken;
        if state.turn_number != turn {
            turn = state.turn_number;
            turn_began = actions;
        }
        match step.stop {
            AiActionsStop::ActionBudgetReached { .. } if step.actions_taken > 0 => {}
            _ => break Some("stuck"),
        }
    };

    let deck_at = |seat: PlayerId| game.deck_at(usize::from(seat.0));
    // As in ai-duel, a finished game counts as finished whatever stopped the driver.
    let (outcome, winner, reason) = match &state.waiting_for {
        WaitingFor::GameOver { winner: Some(seat) } => ("win", Some(deck_at(*seat)), None),
        WaitingFor::GameOver { winner: None } => ("draw", None, None),
        _ => ("unfinished", None, stop),
    };
    json!({
        "outcome": outcome,
        "winner": winner,
        "reason": reason,
        "first": deck_at(state.current_starting_player),
        "turns": state.turn_number,
        "actions": actions,
    })
}
