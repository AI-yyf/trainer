'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { renderWebviewComponent, withFakeWindow } = require('./helpers/loadWebviewModule');

test('the current card identity and focus remain available in one collapsed task disclosure', () => {
  withFakeWindow(() => {
    for (const currentFocus of [undefined, 'Keep the original workspace scope']) {
      const html = renderWebviewComponent('components/training/TrainingWorkbenchView.tsx', 'TrainingWorkbenchView', {
        language: 'en-US',
        cardId: 'restored-card-exact',
        cardOnly: true,
        cardType: 'practice',
        selectedCardStatus: 'active',
        card: {
          title: 'Restored card',
          currentStep: 'Try one boundary',
          currentFocus,
          whyNow: 'One late result',
          deliverable: 'A scoped result',
          verifyItems: ['Run the boundary check'],
          returnWith: 'Bring the current result back',
          nextAfterCompletion: 'Inspect the same boundary',
        },
        handoff: { latestTrainingLearningPhase: 'try' },
        reviewItems: [],
      });
      assert.match(html, /data-training-card-id="restored-card-exact"/);
      assert.doesNotMatch(html, /data-training-core-section|training-current__core-label/);
      const detailsStart = html.indexOf('data-training-card-details="true"');
      const detailsEnd = html.indexOf('</details>', detailsStart);
      assert.ok(detailsStart >= 0 && detailsEnd > detailsStart);
      const details = html.slice(detailsStart, detailsEnd);
      const openingTag = html.slice(html.lastIndexOf('<details', detailsStart), detailsStart);
      assert.doesNotMatch(openingTag, /\bopen\b/);
      assert.equal((html.match(/data-training-card-details="true"/g) ?? []).length, 1);
      const order = [...details.matchAll(/data-training-card-fact="([^"]+)"/g)].map((match) => match[1]);
      assert.deepEqual(
        order.slice(0, currentFocus ? 5 : 4),
        [...(currentFocus ? ['focus'] : []), 'why-now', 'deliverable', 'verify', 'return'],
      );
      if (currentFocus) {
        assert.ok(details.includes(currentFocus));
      }
      assert.doesNotMatch(details, /training-response|coach-composer/);
    }
  });
});
