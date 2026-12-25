import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanUrl, phaseConfig, phaseConfigProblems, publicPhaseStatus } from './phaseConfig.js';

test('everything is off without PHASE_URL', () => {
  for (const env of [{}, { PHASE_URL: '  ' }, { PHASE_URL: 'phase' }, { PHASE_SIM_URL: 'http://sim:4100', PHASE_SIM_TOKEN: 'x' }]) {
    const config = phaseConfig(env);
    assert.equal(config.enabled, false);
    assert.equal(config.simUrl, null);
    assert.equal(config.simToken, null);
    assert.deepEqual(publicPhaseStatus(config), { enabled: false });
  }
});

test('PHASE_URL alone turns on everything but simulations', () => {
  const status = publicPhaseStatus(phaseConfig({ PHASE_URL: 'https://phase.example.com/' }));
  assert.deepEqual(status, { enabled: true, url: 'https://phase.example.com', features: { simulations: false } });
});

test('the browser never sees internal addresses or the token', () => {
  const config = phaseConfig({ PHASE_URL: 'https://p.example.com', PHASE_SERVER_URL: 'http://phase-server:9374', PHASE_SIM_URL: 'http://phase-sim:4100', PHASE_SIM_TOKEN: 'hush' });
  assert.equal(config.simToken, 'hush');
  const sent = JSON.stringify(publicPhaseStatus(config));
  assert.match(sent, /"simulations":true/);
  assert.doesNotMatch(sent, /hush|phase-sim|phase-server/);
});

test('cleanUrl takes only http(s) and drops queries and trailing slashes', () => {
  assert.equal(cleanUrl('http://10.0.0.5:8080/phase//?a=1'), 'http://10.0.0.5:8080/phase');
  assert.equal(cleanUrl('javascript:alert(1)'), null);
  assert.equal(cleanUrl('ws://host/ws'), null);
});

test('problems name bad and orphaned variables', () => {
  assert.deepEqual(phaseConfigProblems({}), []);
  assert.deepEqual(phaseConfigProblems({ PHASE_URL: 'http://p' }), []);
  assert.equal(phaseConfigProblems({ PHASE_URL: 'nope' }).length, 1);
  assert.match(phaseConfigProblems({ PHASE_SIM_URL: 'http://s' })[0], /PHASE_URL is not set/);
});
