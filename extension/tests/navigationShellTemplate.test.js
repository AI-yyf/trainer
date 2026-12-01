'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { loadWebviewModule, renderWebviewComponent } = require('./helpers/loadWebviewModule');

test('AppShell renders two-destination navigation, header controls, and settings entry across all routes', () => {
  const mapping = loadWebviewModule('lib/workbenchDestinations.ts');
  assert.deepEqual(mapping.PRIMARY_DESTINATIONS, ['coach', 'resources']);

  for (const route of ['coach', 'plan', 'resources', 'training', 'progress', 'settings']) {
    const html = renderWebviewComponent('templates/AppShell.tsx', 'AppShell', {
      language: 'en-US',
      direction: 'ltr',
      activeView: route,
      historyOpen: false,
      onHistory() {},
      onLearning() {},
      onNavigate() {},
      children: null,
    });
    const nav = html.slice(html.indexOf('<nav'), html.indexOf('</nav>'));
    assert.equal((nav.match(/<button/g) || []).length, 2);
    assert.ok(html.includes('trainer-learning-toggle'));
    assert.ok(html.includes('trainer-history-toggle'));
    assert.ok(html.includes('trainer-view-nav-settings'));
    assert.equal(
      mapping.primaryDestinationForRoute(route),
      route === 'settings' ? null : route === 'resources' ? 'resources' : 'coach',
    );
  }
});
