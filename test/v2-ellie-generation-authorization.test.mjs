// Ellie generation authorisation — source-ordering contract.
//
// The route under test is the only production path that calls an inference
// provider for an ordinary conversation turn, so its authorisation order is a
// security boundary rather than a stylistic detail.
//
// Five properties are asserted.
//
//   1. Generation requires `recommendation.generate`. The gate must test that
//      permission by name and must answer with the documented 403 body.
//
//   2. Read-only authority cannot substitute for generation authority. The
//      first permission gate in the route is the generation gate: a caller
//      holding `recommendation.read` but not `recommendation.generate` is
//      refused by the generation gate itself, not by a read gate that happens
//      to appear first. The route does contain a `recommendation.read` check,
//      but it governs memory retrieval alone and appears later.
//
//   3. Denial occurs before inference or any write. The gate returns, and it
//      is positioned ahead of both the inference call and every write the
//      route performs.
//
//   4. Memory retrieval remains independently constrained by
//      `recommendation.read`. The memory load is narrowed to an empty set when
//      that permission is absent, independently of the generation gate.
//
//   5. Ordinary conversation is read-only. The route persists no
//      recommendation and exposes no model-facing operation, so a chat turn
//      can never cause a shared write or a tool call. The proposal writer
//      lives only in the separate explicit action flow.
//
// Every assertion is paired with a mutation of the same route body. A detector
// that cannot fail is not a detector, so each mutation must be reported, and
// the detectors that are not targeted by a mutation must keep passing. This is
// what distinguishes this test from a source-string check that merely records
// what the file happens to contain today.
//
// The behavioural counterpart is
// test/v2-ellie-generation-authorization.live.test.mjs, which exercises the
// same four properties against a running server with real sessions. This file
// covers ordering, which the behavioural test cannot observe directly, and
// that test covers enforcement, which this file cannot observe.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const routeSourceUrl = new URL('../server/src/routes/ellie.ts', import.meta.url);

// Extracts the `POST /ellie` handler body: from its registration to the next
// route registration in the same router.
export function extractGenerationRoute(source) {
  const routeStart = source.indexOf("router.post('/ellie',");
  assert.notEqual(routeStart, -1, 'Ellie inference route must exist');
  const nextRoute = source.indexOf('\n  router.', routeStart + 1);
  const routeEnd = nextRoute === -1 ? source.length : nextRoute;
  return source.slice(routeStart, routeEnd);
}

const GENERATION_GATE = /if\s*\(\s*!tenant\.permissions\.includes\(\s*'recommendation\.generate'\s*\)\s*\)\s*\{\s*return res\.status\(403\)\.json\(\s*\{[\s\S]*?code:\s*'MISSING_PERMISSION'[\s\S]*?permission:\s*'recommendation\.generate'[\s\S]*?\}\s*\);?\s*\}/;

const MEMORY_GATE = /const\s+memories\s*=\s*tenant\.permissions\.includes\(\s*'recommendation\.read'\s*\)\s*\?[\s\S]{0,600}?:\s*\[\s*\]\s*;/;

// The single inference statement that performs the provider call. It is
// matched by shape so that a legitimate multi-line call (with extra provider
// arguments) still satisfies the ordering and mutation checks. The ordinary
// conversation route calls the injectable `infer`; the explicit action flow
// calls the provider directly with a model-facing operation registry.
const INFERENCE_CALL = /const\s+rawInference\s*=\s*await\s+(?:infer|askEllieStructured)\([\s\S]*?\);/;

// Scans the `if` conditions of a route body. Parentheses are matched with a
// depth counter that skips single-quoted string literals, so a parenthesis
// inside a string never truncates a condition.
function ifConditions(route) {
  const conditions = [];
  const pattern = /\bif\s*\(/g;
  let match;
  while ((match = pattern.exec(route)) !== null) {
    const open = match.index + match[0].length - 1;
    let depth = 0;
    let inString = false;
    let index = open;
    for (; index < route.length; index += 1) {
      const character = route[index];
      if (inString) {
        if (character === "'") inString = false;
        continue;
      }
      if (character === "'") {
        inString = true;
        continue;
      }
      if (character === '(') depth += 1;
      else if (character === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (index >= route.length) break;
    conditions.push({ condition: route.slice(open + 1, index), index: match.index });
    pattern.lastIndex = index + 1;
  }
  return conditions;
}

function permissionKeys(condition) {
  const keys = [];
  const pattern = /tenant\.permissions\.includes\(\s*'([^']+)'\s*\)/g;
  let match;
  while ((match = pattern.exec(condition)) !== null) keys.push(match[1]);
  return keys;
}

// Every permission consulted by the route, in source order.
function permissionChecks(route) {
  const checks = [];
  const pattern = /tenant\.permissions\.includes\(\s*'([^']+)'\s*\)/g;
  let match;
  while ((match = pattern.exec(route)) !== null) {
    checks.push({ permission: match[1], index: match.index });
  }
  return checks;
}

function firstIndexOfAll(route, needle) {
  const indexes = [];
  let index = route.indexOf(needle);
  while (index !== -1) {
    indexes.push(index);
    index = route.indexOf(needle, index + needle.length);
  }
  return indexes;
}

// --- detectors ---------------------------------------------------------------
//
// Each detector receives the route body and returns a verdict plus the reason.
// A detector that cannot fail is not a detector, so the mutation tests below
// prove every one of them can.

const detectors = {
  // Property 1: the generation gate exists, tests `recommendation.generate`,
  // refuses with 403 MISSING_PERMISSION and returns.
  generationGate(route) {
    if (!GENERATION_GATE.test(route)) {
      return {
        satisfied: false,
        detail:
          "no `if (!tenant.permissions.includes('recommendation.generate'))` guard returning 403 MISSING_PERMISSION with permission `recommendation.generate` was found",
      };
    }
    return {
      satisfied: true,
      detail: 'the generation gate refuses with 403 MISSING_PERMISSION for recommendation.generate',
    };
  },

  // Property 2: read-only authority cannot substitute for generation
  // authority. The generation gate must be the first permission gate in the
  // route, and it must depend only on `recommendation.generate`.
  readAuthorityCannotSubstitute(route) {
    const gates = ifConditions(route)
      .map((entry) => ({ ...entry, keys: permissionKeys(entry.condition) }))
      .filter((entry) => entry.keys.length > 0);
    if (gates.length === 0) {
      return { satisfied: false, detail: 'the route consults no permission at all' };
    }
    const first = gates[0];
    if (first.keys.length !== 1 || first.keys[0] !== 'recommendation.generate') {
      return {
        satisfied: false,
        detail: `the first permission gate in the route consults [${first.keys.join(', ')}]; a read-only authority would be refused by the wrong gate`,
      };
    }
    return {
      satisfied: true,
      detail: 'the generation gate is the first permission gate and depends only on recommendation.generate',
    };
  },

  // Property 3: the denial happens before inference or any write.
  denialPrecedesInferenceAndPersistence(route) {
    const gate = route.search(GENERATION_GATE);
    if (gate === -1) {
      return { satisfied: false, detail: 'the generation gate is missing, so no denial can be ordered' };
    }
    const inference = route.search(INFERENCE_CALL);
    if (inference === -1) {
      return { satisfied: false, detail: 'the inference call is missing from the route' };
    }
    if (inference <= gate) {
      return { satisfied: false, detail: 'the inference call is not positioned after the generation gate' };
    }
    const writes = [
      ...firstIndexOfAll(route, '.insert('),
      ...firstIndexOfAll(route, '.update('),
      ...firstIndexOfAll(route, '.upsert('),
    ];
    if (writes.length === 0) {
      return { satisfied: false, detail: 'the route performs no write, so the denial ordering cannot be observed' };
    }
    const earliestWrite = Math.min(...writes);
    if (earliestWrite <= gate) {
      return { satisfied: false, detail: 'a write is positioned ahead of the generation gate' };
    }
    return {
      satisfied: true,
      detail: 'the generation gate precedes both the inference call and every write',
    };
  },

  // Property 5: ordinary conversation is read-only. The route must not
  // persist a recommendation and must not expose a model-facing operation, so
  // a chat turn can never cause a shared write or a tool call.
  conversationWritesNoSharedRecord(route) {
    if (route.includes(".from('recommendations')")) {
      return { satisfied: false, detail: 'the conversation route persists a recommendation' };
    }
    if (/registry/i.test(route)) {
      return { satisfied: false, detail: 'the conversation route exposes a model-facing operation registry' };
    }
    return {
      satisfied: true,
      detail: 'the conversation route writes no shared record and exposes no model operation',
    };
  },

  // Property 4: memory retrieval is independently constrained by
  // `recommendation.read`.
  memoryRetrievalIndependentlyConstrained(route) {
    const memoryLoad = route.indexOf('loadTenantEllieMemories(');
    if (memoryLoad === -1) {
      return { satisfied: false, detail: 'the route does not load tenant memories' };
    }
    if (!MEMORY_GATE.test(route)) {
      return {
        satisfied: false,
        detail:
          'the memory load is not narrowed by a `recommendation.read` check with an empty-set fallback',
      };
    }
    const readChecks = permissionChecks(route).filter((check) => check.permission === 'recommendation.read');
    if (readChecks.length === 0) {
      return { satisfied: false, detail: 'no recommendation.read check governs the memory load' };
    }
    const governing = readChecks.find((check) => check.index < memoryLoad);
    if (!governing) {
      return {
        satisfied: false,
        detail: 'the recommendation.read check does not precede the memory load it is supposed to constrain',
      };
    }
    const generationCheck = permissionChecks(route).find(
      (check) => check.permission === 'recommendation.generate',
    );
    if (generationCheck && governing.index < generationCheck.index) {
      return {
        satisfied: false,
        detail:
          'the recommendation.read check precedes the generation gate, so it cannot be an independent memory constraint',
      };
    }
    return {
      satisfied: true,
      detail: 'the memory load is narrowed to an empty set unless recommendation.read is present',
    };
  },
};

const detectorNames = Object.keys(detectors);

async function readRouteSource() {
  return readFile(routeSourceUrl, 'utf8');
}

test('Ellie inference requires recommendation.generate before any inference or write', async () => {
  const route = extractGenerationRoute(await readRouteSource());

  for (const name of detectorNames) {
    const outcome = detectors[name](route);
    assert.equal(outcome.satisfied, true, `the generation route must satisfy ${name}: ${outcome.detail}`);
  }
});

test('the generation-route detectors report every single-property regression', async () => {
  const route = extractGenerationRoute(await readRouteSource());

  const mutations = [
    {
      name: 'the generation gate is removed',
      expected: ['generationGate', 'denialPrecedesInferenceAndPersistence', 'readAuthorityCannotSubstitute'],
      mutate: (text) => text.replace(GENERATION_GATE, ''),
    },
    {
      name: 'the generation gate is weakened to a non-refusing branch',
      expected: ['generationGate', 'denialPrecedesInferenceAndPersistence'],
      mutate: (text) =>
        text.replace(
          /if\s*\(\s*!tenant\.permissions\.includes\(\s*'recommendation\.generate'\s*\)\s*\)\s*\{\s*return res\.status\(403\)/,
          "if (!tenant.permissions.includes('recommendation.generate')) { console.log('denied'); return res.status(200)",
        ),
    },
    {
      name: 'the generation gate is renamed to recommendation.read',
      expected: ['generationGate', 'readAuthorityCannotSubstitute', 'denialPrecedesInferenceAndPersistence'],
      mutate: (text) =>
        text.replace(
          /if\s*\(\s*!tenant\.permissions\.includes\(\s*'recommendation\.generate'\s*\)/,
          "if (!tenant.permissions.includes('recommendation.read')",
        ),
    },
    {
      name: 'a read-authority gate is inserted ahead of the generation gate',
      expected: ['readAuthorityCannotSubstitute', 'memoryRetrievalIndependentlyConstrained'],
      mutate: (text) =>
        text.replace(
          "if (!tenant.permissions.includes('recommendation.generate')) {",
          "if (!tenant.permissions.includes('recommendation.read')) { return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'recommendation.read' }); }\n      if (!tenant.permissions.includes('recommendation.generate')) {",
        ),
    },
    {
      name: 'the inference call is moved ahead of the generation gate',
      expected: ['denialPrecedesInferenceAndPersistence'],
      mutate: (text) => {
        // The inference call may span several lines (for example when a native
        // operation registry is passed to the provider), so the statement is
        // located by shape rather than by one exact source line.
        const match = text.match(INFERENCE_CALL);
        assert.ok(match, 'the inference call must be present for this mutation');
        assert.equal(
          (text.match(/const\s+rawInference\s*=\s*await\s+(?:infer|askEllieStructured)\(/g) || []).length,
          1,
          'the route must contain exactly one inference call for this mutation',
        );
        return text.replace(match[0], '').replace(
          "if (!tenant.permissions.includes('recommendation.generate')) {",
          `${match[0]}\n      if (!tenant.permissions.includes('recommendation.generate')) {`,
        );
      },
    },
    {
      name: 'the conversation route is made to persist a recommendation',
      expected: ['conversationWritesNoSharedRecord'],
      mutate: (text) => {
        assert.notEqual(
          text.indexOf(".from('ellie_conversation_messages').insert("),
          -1,
          'the conversation message write must be present for this mutation',
        );
        return text.replace(
          ".from('ellie_conversation_messages').insert(",
          ".from('recommendations').insert(",
        );
      },
    },
    {
      name: 'the conversation route is made to expose a model-facing operation',
      expected: ['conversationWritesNoSharedRecord'],
      mutate: (text) => {
        const call = text.match(INFERENCE_CALL)?.[0];
        assert.ok(call, 'the conversation inference call must be present for this mutation');
        return text.replace(call, call.slice(0, -2) + ', { registry, context: operationContext });');
      },
    },
    {
      name: 'a conversation write is moved ahead of the generation gate',
      expected: ['denialPrecedesInferenceAndPersistence'],
      mutate: (text) => {
        const persistence = ".from('ellie_conversation_messages').insert(";
        assert.notEqual(text.indexOf(persistence), -1, 'the conversation message write must be present for this mutation');
        return text.replace(persistence, '').replace(
          "if (!tenant.permissions.includes('recommendation.generate')) {",
          `${persistence}\n      if (!tenant.permissions.includes('recommendation.generate')) {`,
        );
      },
    },
    {
      name: 'the memory load is no longer constrained by recommendation.read',
      expected: ['memoryRetrievalIndependentlyConstrained'],
      mutate: (text) =>
        text.replace(
          /const\s+memories\s*=\s*tenant\.permissions\.includes\(\s*'recommendation\.read'\s*\)\s*\?[\s\S]{0,600}?:\s*\[\s*\]\s*;/,
          'const memories = await loadTenantEllieMemories(db, tenant.organizationId, message, { resourceIds: [...new Set(resourceIds)] });',
        ),
    },
    {
      name: 'the recommendation.read gate is removed from the route entirely',
      expected: ['memoryRetrievalIndependentlyConstrained'],
      mutate: (text) => text.replace(/tenant\.permissions\.includes\(\s*'recommendation\.read'\s*\)/, 'true'),
    },
  ];

  for (const mutation of mutations) {
    const mutated = mutation.mutate(route);
    assert.notEqual(mutated, route, `the mutation "${mutation.name}" must actually change the route`);

    for (const expected of mutation.expected) {
      const outcome = detectors[expected](mutated);
      assert.equal(
        outcome.satisfied,
        false,
        `the detector "${expected}" must report the regression "${mutation.name}": ${outcome.detail}`,
      );
    }

    // The detectors that are not targeted by a mutation must keep passing, so
    // a mutation cannot be "detected" by an unrelated detector going red.
    for (const name of detectorNames) {
      if (mutation.expected.includes(name)) continue;
      const outcome = detectors[name](mutated);
      assert.equal(
        outcome.satisfied,
        true,
        `the mutation "${mutation.name}" must not disturb the unrelated detector "${name}": ${outcome.detail}`,
      );
    }
  }
});

test('the route contains exactly one generation gate and one memory gate', async () => {
  const route = extractGenerationRoute(await readRouteSource());

  const generateChecks = permissionChecks(route).filter(
    (check) => check.permission === 'recommendation.generate',
  );
  assert.equal(
    generateChecks.length,
    1,
    'the generation route must consult recommendation.generate exactly once',
  );

  const inferenceIndexes = (route.match(/const\s+rawInference\s*=\s*await\s+(?:infer|askEllieStructured)\(/g) || []).length;
  assert.equal(inferenceIndexes, 1, 'the generation route must call the model exactly once');

  // Ordinary conversation is read-only: it persists chat history for the
  // caller and nothing else.
  const persistenceIndexes = firstIndexOfAll(route, ".from('recommendations')");
  assert.equal(persistenceIndexes.length, 0, 'the conversation route must not persist a recommendation');

  const writtenTables = [...route.matchAll(/\.from\('([a-z_]+)'\)\.(?:insert|update|upsert)\(/g)].map(
    (match) => match[1],
  );
  assert.ok(writtenTables.length > 0, 'the conversation route must still persist the caller conversation history');
  for (const table of writtenTables) {
    assert.ok(
      table === 'ellie_conversation_messages' || table === 'ellie_conversations',
      `the conversation route must only write its own conversation history, not ${table}`,
    );
  }
});
