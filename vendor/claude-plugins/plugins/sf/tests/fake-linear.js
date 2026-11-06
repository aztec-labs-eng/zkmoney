'use strict';
// A fake Linear for the triage tests: answers the GraphQL operations that
// lib/linear-api.js sends and serves uploaded files, all in memory, and logs
// every request. Tests call createFakeLinear directly, or load this file with
// `node --require` and SF_TRIAGE_FAKE_LINEAR=<db file> to replace fetch in a
// CLI run; the db file is read at start and written back at exit.

const fs = require('fs');

const API_URL = 'https://api.linear.app/graphql';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

// A page of `list` after the cursor (an index), first items long.
function page(list, first, after) {
  const start = after ? Number(after) : 0;
  const nodes = list.slice(start, start + first);
  const end = start + nodes.length;
  return { nodes, pageInfo: { hasNextPage: end < list.length, endCursor: String(end) } };
}

// db: { issues: { [identifier]: issue }, teams: { [id]: { states, labels } },
//       workspaceLabels, uploads: { [url]: text }, stripFooter, apiKey, calls }
// With apiKey set, an API request carrying any other key gets HTTP 401.
// An issue holds its comments, relations, inverseRelations, and attachments
// as plain arrays; relations name the other issue by identifier.
function createFakeLinear(db) {
  db.calls = db.calls || [];
  let seq = Object.values(db.issues).reduce((n, i) => n + (i.comments || []).length, 0);

  const find = (id) => Object.values(db.issues).find((i) => i.identifier === id || i.id === id) || null;
  const brief = (id) => {
    const i = find(id);
    return { id: i.id, identifier: i.identifier, title: i.title, url: i.url };
  };
  const base = (i) => {
    const { comments, relations, inverseRelations, attachments, ...rest } = i;
    return { ...rest, labels: { nodes: i.labels }, parent: i.parent ? brief(i.parent) : null };
  };
  const allLabels = () => [
    ...Object.entries(db.teams).flatMap(([id, t]) => t.labels.map((l) => ({ ...l, team: { id } }))),
    ...(db.workspaceLabels || []).map((l) => ({ ...l, team: null })),
  ];
  const labelById = (id) => allLabels().find((l) => l.id === id);
  const notFound = () => json({ data: null, errors: [{ message: 'Entity not found: Issue - Could not find referenced Issue.' }] });

  const handlers = {
    Issue: ({ id }) => (find(id) ? { issue: base(find(id)) } : null),
    IssueRelations: ({ id, first, after }) => find(id) && {
      issue: { relations: page(find(id).relations.map((r) => ({ type: r.type, relatedIssue: brief(r.issue) })), first, after) },
    },
    IssueInverseRelations: ({ id, first, after }) => find(id) && {
      issue: { inverseRelations: page(find(id).inverseRelations.map((r) => ({ type: r.type, issue: brief(r.issue) })), first, after) },
    },
    IssueAttachments: ({ id, first, after }) => find(id) && { issue: { attachments: page(find(id).attachments, first, after) } },
    // Newest first, so the client has to sort.
    IssueComments: ({ id, first, after }) => find(id) && { issue: { comments: page([...find(id).comments].reverse(), first, after) } },
    IssueState: ({ id }) => {
      const i = find(id);
      if (!i) return null;
      return { issue: { id: i.id, identifier: i.identifier, state: i.state, labels: { nodes: i.labels }, team: { id: i.team.id, states: { nodes: db.teams[i.team.id].states } } } };
    },
    Labels: ({ first, after }) => ({ issueLabels: page(allLabels(), first, after) }),
    CommentCreate: ({ input }) => {
      const i = find(input.issueId);
      const id = `comment-${++seq}`;
      const body = db.stripFooter ? input.body.replace(/sf:triage run \S+, verdict \w+/, '') : input.body;
      i.comments.push({ id, body, createdAt: new Date(Date.UTC(2026, 9, 29, 0, 0, seq)).toISOString(), url: `${i.url}#${id}` });
      return { commentCreate: { success: true, comment: { id } } };
    },
    CommentUpdate: ({ id, input }) => {
      const c = Object.values(db.issues).flatMap((i) => i.comments).find((x) => x.id === id);
      c.body = input.body;
      return { commentUpdate: { success: true, comment: { id } } };
    },
    LabelCreate: ({ input }) => {
      const label = { id: `label-${input.name}`, name: input.name };
      db.teams[input.teamId].labels.push(label);
      return { issueLabelCreate: { success: true, issueLabel: label } };
    },
    IssueUpdate: ({ id, input }) => {
      const i = find(id);
      if (input.stateId) i.state = db.teams[i.team.id].states.find((s) => s.id === input.stateId);
      for (const l of input.addedLabelIds || []) if (!i.labels.some((x) => x.id === l)) i.labels.push({ id: l, name: labelById(l).name });
      i.labels = i.labels.filter((x) => !(input.removedLabelIds || []).includes(x.id));
      return { issueUpdate: { success: true } };
    },
  };

  async function fetch(url, init = {}) {
    const auth = (init.headers || {}).Authorization || null;
    if (url !== API_URL) {
      db.calls.push({ url, auth });
      return url in (db.uploads || {}) ? new Response(db.uploads[url]) : new Response('missing', { status: 404 });
    }
    const { operationName, variables } = JSON.parse(init.body);
    db.calls.push({ url, auth, operationName, variables });
    if (db.apiKey && auth !== db.apiKey) return json({ errors: [{ message: 'Authentication required' }] }, 401);
    const handler = handlers[operationName];
    if (!handler) return json({ data: null, errors: [{ message: `fake Linear has no ${operationName}` }] });
    const data = handler(variables);
    return data ? json({ data }) : notFound();
  }

  return { fetch, db };
}

if (process.env.SF_TRIAGE_FAKE_LINEAR) {
  const file = process.env.SF_TRIAGE_FAKE_LINEAR;
  const db = JSON.parse(fs.readFileSync(file, 'utf8'));
  globalThis.fetch = createFakeLinear(db).fetch;
  process.on('exit', () => fs.writeFileSync(file, JSON.stringify(db, null, 2)));
}

module.exports = { API_URL, createFakeLinear };
