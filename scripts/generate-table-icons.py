"""Generate shared/icons/table/*.svg: one 24x24 grid, 1.75 stroke, round caps and joins, currentColor."""
import math, os, sys

OUT = os.path.join(sys.argv[1] if len(sys.argv) > 1 else '.', 'shared/icons/table')
os.makedirs(OUT, exist_ok=True)

HEAD = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">'
FILL = 'fill="currentColor"'
DOT = 'fill="currentColor" stroke="none"'

def p(d, extra=''):
    return f'<path d="{d}"{" " + extra if extra else ""}/>'
def c(cx, cy, r, extra=''):
    return f'<circle cx="{cx}" cy="{cy}" r="{r}"{" " + extra if extra else ""}/>'

def sector(cx, cy, r1, r2, a0, a1):
    rad = math.radians
    pt = lambda r, a: (cx + r * math.cos(rad(a)), cy + r * math.sin(rad(a)))
    x0, y0 = pt(r2, a0); x1, y1 = pt(r2, a1); x2, y2 = pt(r1, a1); x3, y3 = pt(r1, a0)
    f = lambda v: f'{v:.2f}'.rstrip('0').rstrip('.')
    return (f'M{f(x0)} {f(y0)}A{r2} {r2} 0 0 1 {f(x1)} {f(y1)}L{f(x2)} {f(y2)}'
            f'A{r1} {r1} 0 0 0 {f(x3)} {f(y3)}Z')

HEART = 'M12 20s-7.25-4.4-7.25-10.1A4.1 4.1 0 0 1 12 7.2a4.1 4.1 0 0 1 7.25 2.7C19.25 15.6 12 20 12 20z'
SHIELD = 'M12 3l7 2.75v5.5c0 4.5-2.9 8-7 9.75-4.1-1.75-7-5.25-7-9.75v-5.5z'
DROP = 'M12 3.5c3.2 4.1 6 7.4 6 10.6a6 6 0 0 1-12 0c0-3.2 2.8-6.5 6-10.6z'
CROWN = 'M4.5 17 3.5 7.5l4.75 3.75L12 5l3.75 6.25 4.75-3.75-1 9.5z'
DOOR = 'M6 20.5V10a6 6 0 0 1 12 0v10.5z'
MOON = 'M19.5 14.6A7.75 7.75 0 1 1 9.4 4.5a6.25 6.25 0 0 0 10.1 10.1z'
RING_O = p('M4.01 14.91A8.5 6 -20 1 1 19.99 9.09A8.5 6 -20 1 1 4.01 14.91Z')
RING_I = p('M7.30 13.71A5 3.2 -20 1 1 16.70 10.29A5 3.2 -20 1 1 7.30 13.71Z')
RING_HOLE = 'M6.46 14.02A5.9 4.1 -20 1 1 17.54 9.98A5.9 4.1 -20 1 1 6.46 14.02Z'
EO = 'fill="currentColor" fill-rule="evenodd"'
SWORD_HOLE = 'M10.4 5.9h3.2v6.7h2.4v2.8h-2.4v2.2h-3.2v-2.2H8v-2.8h2.4z'
POISON_HOLE = 'M10.4 9.6h3.2v8.8h-3.2z'
KNOB_HOLE = 'M12.6 15a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0-3.8 0z'
FLAG_WAVE = 'M5.5 21V4M5.5 4.75c2.6-1.5 4.9 1.5 7.25 0s4.4-1.25 5.75 0v8.5c-1.35-1.25-3.4-1.5-5.75 0s-4.65-1.5-7.25 0'
SUN_RAYS = ''.join(p(f'M{12 + 6.5 * math.cos(math.radians(a)):.2f} {12 + 6.5 * math.sin(math.radians(a)):.2f}L{12 + 8.75 * math.cos(math.radians(a)):.2f} {12 + 8.75 * math.sin(math.radians(a)):.2f}') for a in range(0, 360, 45))
CITY = 'M3.5 20.5h17M5.5 20.5V11l3.5-2v11.5M9 20.5V4.5h6v16M15 20.5V9l3.5 2v9.5'

ICONS = {
    # Counters and table state
    'life': p(HEART),
    'life-filled': p(HEART, FILL),
    'commander-damage': p(SHIELD) + p('M12 6.75v7.25M9.5 14h5M12 14v2.75'),
    'commander-damage-filled': p(SHIELD + SWORD_HOLE, EO),
    'partner': p('M9 4.25l5 2v3.9c0 3.4-2.1 5.9-5 7.1-2.9-1.2-5-3.7-5-7.1v-3.9z') + p('M16.5 9.25l3.5 1.4v2.8c0 2.4-1.5 4.2-3.5 5.05-1.1-.5-2-1.2-2.6-2.1'),
    'poison': p(DROP) + p('M12 10.5v7'),
    'poison-filled': p(DROP + POISON_HOLE, EO),
    'energy': p('M13.25 2.75 5.5 13.25h6l-1 8 8-10.75h-6z'),
    'experience': p('M12 3.25l2.2 5.4 5.8.45-4.45 3.75 1.4 5.65L12 15.4l-4.95 3.1 1.4-5.65L4 9.1l5.8-.45z'),
    'rad': c(12, 12, 1.5, DOT) + ''.join(p(sector(12, 12, 3.25, 8.5, a - 30, a + 30)) for a in (-90, 30, 150)),
    'storm': p('M4 5h16M6 9h13M8.5 13h8.5M10.5 17h4.5M11.5 21h1.5'),
    'commander-tax': p('M3.5 12.25 11.25 4.5h8.25v8.25l-7.75 7.75z') + c(15.75, 8.25, 1.4) + p('M8.25 13.75l2 2'),
    'monarch': p(CROWN) + p('M5 20.25h14'),
    'monarch-filled': p(CROWN, FILL) + p('M5 20.25h14'),
    'initiative': p(DOOR) + p('M3.5 20.5h17') + c(14.5, 15, 0.85, DOT),
    'initiative-filled': p(DOOR + KNOB_HOLE, EO) + p('M3.5 20.5h17'),
    'ring': RING_O + RING_I,
    'ring-filled': p('M4.01 14.91A8.5 6 -20 1 1 19.99 9.09A8.5 6 -20 1 1 4.01 14.91Z' + RING_HOLE, EO),
    'day': c(12, 12, 4) + SUN_RAYS,
    'day-filled': c(12, 12, 4, FILL) + SUN_RAYS,
    'night': p(MOON),
    'night-filled': p(MOON, FILL),
    'city-blessing': p(CITY) + p('M11.25 8.5h1.5M11.25 12h1.5M11.25 15.5h1.5'),
    'city-blessing-filled': p('M4.75 20.5v-9l2.75-1.6v10.6zM10.25 20.5V4.5h3.5v16zM16.5 20.5V9.9l2.75 1.6v9z', FILL) + p('M3.5 20.5h17'),
    'team': c(8.75, 7.5, 2.5) + c(15.25, 7.5, 2.5) + p('M4.5 20v-2.25A4.25 4.25 0 0 1 8.75 13.5h6.5a4.25 4.25 0 0 1 4.25 4.25V20'),
    'players': c(9, 8, 3) + p('M3.5 19.75a5.5 5.5 0 0 1 11 0') + c(16.75, 9, 2.4) + p('M15.25 14.4a4.5 4.5 0 0 1 5.25 4.85'),
    'ko': p('M12 3.5a7.5 7.5 0 0 0-7.5 7.5c0 2.6 1.3 4.35 3 5.3v3.2h9v-3.2c1.7-.95 3-2.7 3-5.3A7.5 7.5 0 0 0 12 3.5z') + c(9.1, 11.25, 1.6, DOT) + c(14.9, 11.25, 1.6, DOT) + p('M10.5 19.5v-2M13.5 19.5v-2'),
    'trophy': p('M7.25 4h9.5v5a4.75 4.75 0 0 1-9.5 0zM7.25 6H4.5v1.25a3.25 3.25 0 0 0 3.25 3.25M16.75 6h2.75v1.25a3.25 3.25 0 0 1-3.25 3.25M12 13.75v3.5M8.5 20.5h7M9.5 20.5c0-1.75 1.1-3.25 2.5-3.25s2.5 1.5 2.5 3.25'),
    'concede': p(FLAG_WAVE),
    # Tools
    'd6': '<rect x="4" y="4" width="16" height="16" rx="3.25"/>' + c(8.5, 8.5, 1.3, DOT) + c(12, 12, 1.3, DOT) + c(15.5, 15.5, 1.3, DOT),
    'd20': p('M12 2.75l8 4.6v9.3l-8 4.6-8-4.6v-9.3z') + p('M12 7.25l4.5 7.75h-9zM12 2.75v4.5M4 7.35l3.5 7.65M20 7.35l-3.5 7.65M7.5 15 4 16.65M16.5 15l3.5 1.65M7.5 15 12 21.25 16.5 15'),
    'coin': c(12, 12, 8.5) + c(12, 12, 5.25),
    'first-player': c(12, 12, 8.5) + p('M10.25 9.25l2.25-1.75v9M10.25 16.5h4.5'),
    'timer': c(12, 13.5, 7.5) + p('M12 13.5V9.75M10 2.75h4M12 2.75V6M18.25 6.75l1.25-1.25'),
    'chess-clock': '<rect x="2.5" y="8.5" width="19" height="12" rx="2.5"/>' + c(8, 14.5, 3) + c(16, 14.5, 3) + p('M8 14.5v-1.75M16 14.5l1.25-1.25M8 8.5V6M6.5 6h3M16 8.5V5.5'),
    'blitz': c(12, 13.5, 7.5) + p('M13 9.25l-3 4.75h3.5l-2 4.25M10 2.75h4M12 2.75V6'),
    'undo': p('M9 14.5 4.25 9.75 9 5') + p('M4.25 9.75h10.25a5.25 5.25 0 0 1 0 10.5H11'),
    'redo': p('M15 14.5l4.75-4.75L15 5') + p('M19.75 9.75H9.5a5.25 5.25 0 0 0 0 10.5H13'),
    'history': p('M3.75 12a8.25 8.25 0 1 0 2.4-5.85') + p('M3.75 4.25v4h4') + p('M12 7.75V12l3 2'),
    'settings': p('M4 6h9.5M17.5 6H20M4 12h3M11 12h9M4 18h11M19 18h1') + c(15.5, 6, 2) + c(9, 12, 2) + c(17, 18, 2),
    'end-game': p('M5.5 21V3.75M5.5 4h13.75v9.25H5.5') + ''.join(f'<rect x="{x}" y="{y}" width="3.44" height="3.08" {DOT}/>' for x, y in [(5.5, 4), (12.38, 4), (8.94, 7.08), (15.81, 7.08), (5.5, 10.17), (12.38, 10.17)]),
    'swap-seats': p('M7.25 3.75 3.75 7.25l3.5 3.5M3.75 7.25h13M16.75 13.25l3.5 3.5-3.5 3.5M20.25 16.75h-13'),
    'random': p('M3.5 7h3.25c4.25 0 5.25 10 9.75 10h4M17.75 14.25l2.75 2.75-2.75 2.75M3.5 17h3.25c1.55 0 2.65-1.5 3.6-3.5M13.4 10.5C14.35 8.5 15.45 7 17 7h3.5M17.75 4.25 20.5 7l-2.75 2.75'),
    'menu': p('M4.5 7h15M4.5 12h15M4.5 17h15'),
    'plus': p('M12 5v14M5 12h14'),
    'minus': p('M5 12h14'),
    'close': p('M6 6l12 12M18 6 6 18'),
    'check': p('M4.5 12.5l5 5 10-11'),
    'edit': p('M4 20h4L19 9a2.83 2.83 0 0 0-4-4L4 16z') + p('M13.5 6.5l4 4'),
    'pause': p('M8.5 5v14M15.5 5v14'),
    'play': p('M7 4.75v14.5L19 12z'),
    'deck': '<rect x="7.25" y="3.5" width="12" height="16" rx="2"/>' + p('M4.75 6.75v12.5a2 2 0 0 0 2 2h9.5'),
    'commander': '<rect x="5" y="2.75" width="14" height="18.5" rx="2.25"/>' + p('M8.5 14.25 7.9 9.5l2.6 1.9L12 8.5l1.5 2.9 2.6-1.9-.6 4.75z') + p('M8.75 17.25h6.5'),
    'log': p('M5 4.75A1.75 1.75 0 0 1 6.75 3H19v14.75H6.75A1.75 1.75 0 0 0 5 19.5zM5 19.5a1.75 1.75 0 0 0 1.75 1.75H19v-3.5') + p('M9 10.25l2 2 4-4'),
    'art': '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/>' + c(9, 9.5, 1.75) + p('M3.5 17.25l4.75-4.75 3.5 3.5 3-3 5.75 5.75'),
    'stats': p('M4 20h16M7 16.5v-4M11.5 16.5V7M16 16.5v-6.5'),
    # Planechase and Archenemy
    'planechase': '<rect x="2.5" y="6" width="19" height="12" rx="2.25"/>' + c(12, 12, 3) + p('M12 6v-2.5M12 20.5V18'),
    'planeswalk': c(12, 12, 8.5) + p('M7.75 12h8.5M13 8.75 16.25 12 13 15.25'),
    'chaos': p('M12 12a1.5 1.5 0 1 1 1.5 1.5 3 3 0 0 1-3-3 4.5 4.5 0 0 1 4.5-4.5 6 6 0 0 1 6 6 7.5 7.5 0 0 1-7.5 7.5 8.5 8.5 0 0 1-8.5-8.5'),
    'planar-die': '<rect x="4" y="4" width="16" height="16" rx="3.25"/>' + c(12, 12, 3.5) + p('M12 12h2.25M13.5 10.75 14.75 12l-1.25 1.25'),
    'archenemy': p('M5 3.75c0 4 1.75 6.5 3.75 7.25M19 3.75c0 4-1.75 6.5-3.75 7.25') + p('M6.75 13c0-2.6 2.3-4.25 5.25-4.25s5.25 1.65 5.25 4.25v4.25L15.25 21h-6.5l-2-3.75z') + p('M9.25 14.25l1.75.75M14.75 14.25 13 15'),
    'scheme': p('M7.5 3.75H18a2 2 0 0 1 2 2v1.5h-3.25M7.5 3.75a2 2 0 0 0-2 2v12.5a2 2 0 0 0 2 2h7.25a2 2 0 0 0 2-2V5.75a2 2 0 0 0-2-2M9 9h4.75M9 12.5h4.75M9 16h2.5'),
}

for name, body in ICONS.items():
    with open(os.path.join(OUT, f'{name}.svg'), 'w') as f:
        f.write(f'{HEAD}{body}</svg>\n')
print(len(ICONS), 'icons')
