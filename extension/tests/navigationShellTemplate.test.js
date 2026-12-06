'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { loadWebviewModule, renderWebviewComponent } = require('./helpers/loadWebviewModule');

test('AppShell renders two-destination navigation, header controls, and settings entry across all routes', () => {
  const mapping = loadWebviewModule('lib/composerDock.ts');
  assert.deepEqual(mapping.PRIMARY_DESTINATIONS, ['coach', 'resources']);

  for (const route of ['coach', 'plan', 'resources', 'training', 'progress', 'settings']) {
    const html = renderWebviewComponent('app/AppShell.tsx', 'AppShell', {
      language: 'en-US',
      direction: 'ltr',
      activeView: route,
      historyOpen: false,
      onHistory() {},
      onLearning() {},
      onNavigate() {},
      children: null,
    });
    assert.ok(html.includes('trainer-view-nav-coach'));
    assert.ok(html.includes('trainer-view-nav-resources'));
    assert.equal(html.includes('app-shell-nav'), false);
    assert.ok(html.includes('trainer-learning-toggle'));
    assert.ok(html.includes('trainer-history-toggle'));
    assert.ok(html.includes('trainer-view-nav-settings'));
    assert.equal(
      mapping.primaryDestinationForRoute(route),
      route === 'settings' ? null : route === 'resources' ? 'resources' : 'coach',
    );
  }
});
