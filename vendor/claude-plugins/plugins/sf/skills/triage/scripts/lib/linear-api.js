'use strict';
// Linear GraphQL API access for sf:triage, used when LINEAR_API_KEY is set:
// capture an issue's bundle exactly as the API returns it, read the state a
// publish plan needs, and apply that plan. Every request goes through the
// injected fetch, so tests never touch the network; triage.js writes files.

const { parseFooter, planLinearUpdate } = require('./linear');

const API_URL = 'https://api.linear.app/graphql';
const UPLOADS_HOST = 'uploads.linear.app';
const PAGE_SIZE = 50;
// Relations whose issues are captured into links/, besides the parent.
const LINKED_RELATIONS = ['related', 'duplicate'];

class LinearApiError extends Error {
  constructor(message, { notFound = false, unauthorized = false } = {}) {
    super(message);
    this.notFound = notFound;
    this.unauthorized = unauthorized;
  }
}

function createClient({ apiKey, fetch, endpoint = API_URL, pageSize = PAGE_SIZE }) {
  async function graphql(operationName, query, variables = {}) {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: apiKey },
      body: JSON.stringify({ operationName, query, variables }),
    });
    if (res.status === 401 || res.status === 403) {
      throw new LinearApiError(`Linear rejected LINEAR_API_KEY (HTTP ${res.status})`, { unauthorized: true });
    }
    let json = null;
    try {
      json = JSON.parse(await res.text());
    } catch {
      json = null;
    }
    if (json && Array.isArray(json.errors) && json.errors.length) {
      const message = json.errors.map((e) => e.message).join('; ');
      throw new LinearApiError(`${operationName}: ${message}`, { notFound: /not found/i.test(message) });
    }
    if (!res.ok || !json || !json.data) throw new LinearApiError(`${operationName}: HTTP ${res.status}`);
    return json.data;
  }

  // The key goes only to Linear's own upload host, never to other URLs.
  async function download(url) {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.hostname !== UPLOADS_HOST) throw new LinearApiError(`not a Linear upload: ${url}`);
    const res = await fetch(url, { headers: { Authorization: apiKey } });
    if (!res.ok) throw new LinearApiError(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  return { graphql, download, pageSize };
}

const ISSUE_FIELDS = `id identifier title description url priority priorityLabel estimate createdAt updatedAt
  state { id name type } team { id key name } labels { nodes { id name } }
  creator { id name displayName } assignee { id name displayName } project { id name }
  parent { id identifier title url }`;

const ISSUE_CONNECTIONS = {
  relations: 'type relatedIssue { id identifier title url }',
  inverseRelations: 'type issue { id identifier title url }',
  attachments: 'id title subtitle url createdAt',
  comments: 'id body createdAt updatedAt editedAt url user { id name displayName } parent { id }',
};

function opName(field) {
  return `Issue${field[0].toUpperCase()}${field.slice(1)}`;
}

async function getIssue(client, id) {
  const data = await client.graphql('Issue', `query Issue($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} } }`, { id });
  if (!data.issue) throw new LinearApiError(`Issue ${id} not found`, { notFound: true });
  return data.issue;
}

// Every node of one of the issue's connections, all pages.
async function issueNodes(client, id, field) {
  const name = opName(field);
  const query = `query ${name}($id: String!, $first: Int!, $after: String) {
    issue(id: $id) { ${field}(first: $first, after: $after) { nodes { ${ISSUE_CONNECTIONS[field]} } pageInfo { hasNextPage endCursor } } }
  }`;
  const nodes = [];
  let after = null;
  do {
    const data = await client.graphql(name, query, { id, first: client.pageSize, after });
    if (!data.issue) throw new LinearApiError(`Issue ${id} not found`, { notFound: true });
    const conn = data.issue[field];
    nodes.push(...conn.nodes);
    after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
  } while (after);
  return nodes;
}

function byCreatedAt(a, b) {
  return String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id));
}

const MD_LINK = /!?\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g;
const BARE_URL = /https?:\/\/[^\s<>()[\]"'`]+/g;

// URLs in Markdown text, in order, with the link text when there is one.
function linksIn(text) {
  const found = new Map();
  for (const m of String(text || '').matchAll(MD_LINK)) if (!found.has(m[2])) found.set(m[2], m[1]);
  for (const m of String(text || '').matchAll(BARE_URL)) {
    const url = m[0].replace(/[.,;:!?]+$/, '');
    if (!found.has(url)) found.set(url, '');
  }
  return [...found].map(([url, label]) => ({ url, label }));
}

function classify(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.hostname === UPLOADS_HOST) return { kind: 'file' };
  const issue = /^\/[^/]+\/issue\/([A-Za-z][A-Za-z0-9]*-[1-9]\d*)/.exec(u.pathname);
  if (u.hostname === 'linear.app' && issue) return { kind: 'issue', identifier: issue[1].toUpperCase() };
  if (u.hostname === 'github.com' && /\/pull\/\d+/.test(u.pathname)) return { kind: 'pr' };
  return { kind: 'url' };
}

function fileName(label, url) {
  const raw = label || decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '');
  return raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|-+$/g, '').slice(0, 80) || 'file';
}

// The issue with its relations and attachments, every comment oldest first,
// related, duplicate, parent, and mentioned issues, every Linear-hosted file
// in the attachments, description, and comments (downloaded at once), and
// the external links left for the coordinator to capture.
async function captureIssue(client, identifier) {
  const base = await getIssue(client, identifier);
  const connections = {};
  for (const field of ['relations', 'inverseRelations', 'attachments']) {
    connections[field] = await issueNodes(client, identifier, field);
  }
  const comments = (await issueNodes(client, identifier, 'comments')).sort(byCreatedAt);
  const issue = {
    ...base,
    relations: { nodes: connections.relations },
    inverseRelations: { nodes: connections.inverseRelations },
    attachments: { nodes: connections.attachments },
  };

  const linkedRefs = new Map();
  const link = (id, relation) => {
    if (id && id !== base.identifier && !linkedRefs.has(id)) linkedRefs.set(id, relation);
  };
  for (const r of connections.relations) if (LINKED_RELATIONS.includes(r.type)) link(r.relatedIssue.identifier, r.type);
  for (const r of connections.inverseRelations) if (LINKED_RELATIONS.includes(r.type)) link(r.issue.identifier, r.type);
  if (base.parent) link(base.parent.identifier, 'parent');

  const fileRefs = new Map();
  const external = new Map();
  const consider = (url, label, from) => {
    const c = classify(url);
    if (!c || url === base.url) return;
    if (c.kind === 'file') {
      if (!fileRefs.has(url)) fileRefs.set(url, { url, name: fileName(label, url), from });
    } else if (c.kind === 'issue') {
      link(c.identifier, 'mentioned');
    } else if (!external.has(url)) {
      external.set(url, { url, kind: c.kind, from });
    }
  };
  for (const a of connections.attachments) consider(a.url, a.title, 'attachment');
  for (const l of linksIn(base.description)) consider(l.url, l.label, 'description');
  for (const c of comments) for (const l of linksIn(c.body)) consider(l.url, l.label, `comment ${c.id}`);

  const files = [];
  for (const f of fileRefs.values()) {
    try {
      files.push({ ...f, data: await client.download(f.url) });
    } catch (e) {
      files.push({ ...f, error: `download failed: ${e.message}` });
    }
  }
  const linked = [];
  for (const [id, relation] of linkedRefs) {
    try {
      linked.push({ identifier: id, relation, issue: await getIssue(client, id) });
    } catch (e) {
      linked.push({ identifier: id, relation, error: e.notFound ? 'not found or not accessible' : e.message });
    }
  }
  return { issue, comments, files, linked, external: [...external.values()] };
}

async function allLabels(client) {
  const query = `query Labels($first: Int!, $after: String) {
    issueLabels(first: $first, after: $after) { nodes { id name team { id } } pageInfo { hasNextPage endCursor } }
  }`;
  const nodes = [];
  let after = null;
  do {
    const data = await client.graphql('Labels', query, { first: client.pageSize, after });
    nodes.push(...data.issueLabels.nodes);
    after = data.issueLabels.pageInfo.hasNextPage ? data.issueLabels.pageInfo.endCursor : null;
  } while (after);
  return nodes;
}

async function issueStatus(client, identifier) {
  const data = await client.graphql('IssueState', `query IssueState($id: String!) {
    issue(id: $id) { id identifier state { id name type } labels(first: 250) { nodes { id name } }
      team { id states(first: 250) { nodes { id name type position } } } }
  }`, { id: identifier });
  if (!data.issue) throw new LinearApiError(`Issue ${identifier} not found`, { notFound: true });
  return data.issue;
}

// The state planLinearUpdate reads, plus the IDs a publish needs. Labels the
// issue's team can use are its own and the workspace's.
async function readState(client, identifier) {
  const issue = await issueStatus(client, identifier);
  const comments = await issueNodes(client, identifier, 'comments');
  const usable = (await allLabels(client)).filter((l) => !l.team || l.team.id === issue.team.id);
  const labelIds = {};
  for (const l of [...usable, ...issue.labels.nodes]) labelIds[l.name.toLowerCase()] = l.id;
  return {
    issue: { id: issue.identifier, status: { name: issue.state.name, type: issue.state.type }, labels: issue.labels.nodes.map((l) => l.name) },
    comments: comments.map((c) => ({ id: c.id, body: c.body })),
    teamStates: issue.team.states.nodes.map((s) => ({ id: s.id, name: s.name, type: s.type, position: s.position })),
    teamLabels: usable.map((l) => l.name),
    ids: { issue: issue.id, team: issue.team.id, labels: labelIds },
  };
}

// Mutations select only success and IDs, so nothing large comes back, and
// their inputs carry only a comment body, label IDs, or a state ID.
async function mutate(client, name, query, variables, field) {
  const data = await client.graphql(name, query, variables);
  if (!data[field] || data[field].success !== true) throw new LinearApiError(`${name} did not succeed`);
  return data[field];
}

// Apply the plan for this run against fresh state, in order: the comment,
// then a read-back that must find this run's footer, then labels, then the
// status. Re-planning from fresh state makes a rerun apply only what is still
// missing. Returns { ok, plan, record }; a failed step stops the rest.
async function publish(client, { identifier, runId, verdict, labels, body }) {
  const record = { startedAt: new Date().toISOString(), steps: [], comment: null, labels: { created: [], added: [], removed: [] } };
  let plan = null;
  try {
    const state = await readState(client, identifier);
    plan = planLinearUpdate({ runId, verdict, labels, body, state });
    record.statusBefore = state.issue.status.name;

    const c = plan.comment;
    if (c.action === 'create') {
      await mutate(client, 'CommentCreate', `mutation CommentCreate($input: CommentCreateInput!) {
        commentCreate(input: $input) { success comment { id } } }`, { input: { issueId: state.ids.issue, body } }, 'commentCreate');
    } else if (c.action === 'update') {
      await mutate(client, 'CommentUpdate', `mutation CommentUpdate($id: String!, $input: CommentUpdateInput!) {
        commentUpdate(id: $id, input: $input) { success comment { id } } }`, { id: c.id, input: { body } }, 'commentUpdate');
    }
    record.steps.push(`comment ${c.action}`);

    const saved = (await issueNodes(client, identifier, 'comments')).find((x) => {
      const mark = parseFooter(x.body);
      return mark && mark.runId === runId && mark.verdict === verdict;
    });
    if (!saved) {
      record.error = `No comment with the footer "sf:triage run ${runId}, verdict ${verdict}" was found after saving, so no label or status was changed.`;
      return { ok: false, plan, record };
    }
    record.comment = { id: saved.id, url: saved.url || null, action: c.action };
    record.steps.push('footer confirmed');

    const ids = { ...state.ids.labels };
    for (const name of plan.labels.create) {
      const made = await mutate(client, 'LabelCreate', `mutation LabelCreate($input: IssueLabelCreateInput!) {
        issueLabelCreate(input: $input) { success issueLabel { id name } } }`, { input: { name, teamId: state.ids.team } }, 'issueLabelCreate');
      ids[name.toLowerCase()] = made.issueLabel.id;
      record.labels.created.push(name);
    }
    const idOf = (name) => {
      const id = ids[name.toLowerCase()];
      if (!id) throw new LinearApiError(`no ID for label ${name}`);
      return id;
    };
    if (plan.labels.add.length || plan.labels.remove.length) {
      await mutate(client, 'IssueUpdate', `mutation IssueUpdate($id: String!, $input: IssueUpdateInput!) {
        issueUpdate(id: $id, input: $input) { success } }`,
      { id: state.ids.issue, input: { addedLabelIds: plan.labels.add.map(idOf), removedLabelIds: plan.labels.remove.map(idOf) } }, 'issueUpdate');
      record.labels.added.push(...plan.labels.add);
      record.labels.removed.push(...plan.labels.remove);
      record.steps.push('labels');
    }

    if (plan.state.action === 'set') {
      await mutate(client, 'IssueUpdate', `mutation IssueUpdate($id: String!, $input: IssueUpdateInput!) {
        issueUpdate(id: $id, input: $input) { success } }`, { id: state.ids.issue, input: { stateId: plan.state.id } }, 'issueUpdate');
      record.steps.push(`status ${plan.state.name}`);
    }

    const after = await issueStatus(client, identifier);
    record.statusAfter = after.state.name;
    record.labelsAfter = after.labels.nodes.map((l) => l.name);
    return { ok: true, plan, record };
  } catch (e) {
    record.error = e.message;
    return { ok: false, plan, record };
  } finally {
    record.finishedAt = new Date().toISOString();
  }
}

module.exports = {
  API_URL,
  UPLOADS_HOST,
  LinearApiError,
  createClient,
  linksIn,
  captureIssue,
  readState,
  publish,
};
