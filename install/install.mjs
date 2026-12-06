#!/usr/bin/env node
/*
 * Merge Gate installer: installs the whole ServiceNow side through REST, and optionally sets the GitHub secrets.
 *
 *   SN_INSTANCE=https://devXXXXX.service-now.com SN_USER=admin SN_PASSWORD='***' \
 *   GITHUB_STATUS_TOKEN=github_pat_xxx  DEVOPS_TOOL_NAME='GitHub'  \
 *   node install/install.mjs [--dry-run] [--github] [--only devops]
 *
 * Env
 *   SN_INSTANCE, SN_USER, SN_PASSWORD   required (an admin on the PDI)
 *   SCOPE                default x_coax_merge (use x_<your company code>_merge if the PDI refuses it)
 *   GITHUB_REPO          default luc289/patch-relay-merge-gate
 *   GITHUB_STATUS_TOKEN  token ServiceNow uses to set commit statuses (fine-grained PAT, Commit statuses: RW)
 *   DEVOPS_TOOL_NAME     name of your EXISTING DevOps CV GitHub tool to reuse (auto-picked if only one)
 *
 * Flags
 *   --dry-run      print what would be done, no network calls
 *   --github       also set the repo secrets with the gh CLI (SN_INSTANCE_URL, SN_MERGE_GATE_USER/PASSWORD)
 *   --only devops  re-run only the DevOps CV part (after the repo is discovered / the pipeline has run once)
 *
 * How it works
 *   - Metadata (app, table, columns, script include, business rules, REST API, properties, alias, groups,
 *     role, user) is created with the Table API. The user preference apps.current_app is switched to the
 *     Merge Gate app during the install so records land in that scope, then restored.
 *   - The decision table (sn_dt.DecisionTableAPI) and the DevOps CV linking need server-side code, so the
 *     installer creates a one-shot Scheduled Script Execution, waits for its log, and deletes it.
 *   - Idempotent: re-running updates records found by their natural key.
 */
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const WITH_GH = args.includes('--github');
const ONLY = args.includes('--only') ? args[args.indexOf('--only') + 1] : '';

const INSTANCE = (process.env.SN_INSTANCE || (DRY ? 'https://dev00000.service-now.com' : '')).replace(/\/$/, '');
const USER = process.env.SN_USER || (DRY ? 'admin' : '');
const PASS = process.env.SN_PASSWORD || (DRY ? 'x' : '');
const SCOPE = process.env.SCOPE || 'x_coax_merge';
const REPO = process.env.GITHUB_REPO || 'luc289/patch-relay-merge-gate';
const GH_TOKEN = process.env.GITHUB_STATUS_TOKEN || '';
const TOOL_NAME = process.env.DEVOPS_TOOL_NAME || '';
const TABLE = `${SCOPE}_request`;

if (!INSTANCE || !USER || !PASS) {
  console.error('Set SN_INSTANCE, SN_USER and SN_PASSWORD.');
  process.exit(1);
}

const src = (p) => readFileSync(join(ROOT, p), 'utf8').replaceAll('x_coax_merge', SCOPE);
const log = (...m) => console.log(...m);
const step = (m) => log(`\n== ${m}`);
const AUTH = 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64');
let dryId = 0;

/* ------------------------------------------------------------------ */
/* REST helpers                                                        */
/* ------------------------------------------------------------------ */
async function api(method, path, body, params = {}) {
  const url = new URL(INSTANCE + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  if (DRY) {
    if (method !== 'GET') log(`  [dry] ${method} ${url.pathname}${url.search} ${body ? JSON.stringify(body).slice(0, 110) : ''}`);
    if (method === 'GET') return { result: [] };
    return { result: { sys_id: `dry${++dryId}`, base_uri: `/api/${SCOPE}/merge_gate` } };
  }
  const res = await fetch(url, {
    method,
    headers: { Authorization: AUTH, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url.pathname} -> HTTP ${res.status}: ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : {};
}

async function findOne(table, query, fields = 'sys_id') {
  const r = await api('GET', `/api/now/table/${table}`, null, {
    sysparm_query: query, sysparm_limit: '1', sysparm_fields: fields,
  });
  return (r.result || [])[0] || null;
}

/** Create or update by encoded query. displayValue=true lets password fields be set in clear. */
async function upsert(table, query, values, { displayValue = false, createOnly = false } = {}) {
  const found = await findOne(table, query);
  const params = displayValue ? { sysparm_input_display_value: 'true' } : {};
  if (found) {
    if (!createOnly) await api('PATCH', `/api/now/table/${table}/${found.sys_id}`, values, params);
    log(`  ok      ${table} [${query}]`);
    return found.sys_id;
  }
  const r = await api('POST', `/api/now/table/${table}`, values, params);
  log(`  created ${table} [${query}]`);
  return r.result.sys_id;
}

/** Runs server-side JavaScript once as a Scheduled Script Execution and returns its log. */
async function runServerScript(name, script, logProperty, timeoutSec = 240) {
  await upsert('sys_properties', `name=${logProperty}`, { name: logProperty, value: '', type: 'string' });
  const start = new Date(Date.now() + 5000).toISOString().replace('T', ' ').slice(0, 19); // UTC
  const job = await api('POST', '/api/now/table/sysauto_script', {
    name: `[Merge Gate installer] ${name}`, script, run_type: 'once', run_start: start, active: 'true', run_as: me,
  });
  const jobId = job.result.sys_id;
  log(`  scheduled job ${jobId}, waiting for its log...`);
  if (DRY) return { status: 'done', log: ['(dry run)'] };
  const deadline = Date.now() + timeoutSec * 1000;
  let out = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5000));
    const p = await findOne('sys_properties', `name=${logProperty}`, 'value');
    if (p && p.value) { out = JSON.parse(p.value); break; }
    process.stdout.write('.');
  }
  await api('DELETE', `/api/now/table/sysauto_script/${jobId}`).catch(() => {});
  if (!out) throw new Error(`${name}: no result after ${timeoutSec}s (check System Logs and the scheduler)`);
  out.log.forEach((l) => log('   ' + l));
  if (out.status !== 'done') throw new Error(`${name} failed`);
  return out;
}

/* ------------------------------------------------------------------ */
/* Install                                                             */
/* ------------------------------------------------------------------ */
let me = 'dry-user';
let prevAppPref = null;
let appId = '';

async function setCurrentApp(sysId) {
  await upsert('sys_user_preference', `user=${me}^name=apps.current_app`, { user: me, name: 'apps.current_app', value: sysId });
}

async function main() {
  log(`Merge Gate installer -> ${INSTANCE}  scope=${SCOPE}  repo=${REPO}${DRY ? '  (DRY RUN)' : ''}`);

  step('Connection');
  const u = await findOne('sys_user', `user_name=${USER}`, 'sys_id,name');
  if (u) me = u.sys_id; else if (!DRY) throw new Error(`user ${USER} not found`);
  const pref = await findOne('sys_user_preference', `user=${me}^name=apps.current_app`, 'sys_id,value');
  prevAppPref = pref ? pref.value : null;
  const globalScope = await findOne('sys_scope', 'scope=global');

  step('Application');
  appId = await upsert('sys_app', `scope=${SCOPE}`, {
    name: 'Merge Gate', scope: SCOPE, version: '1.0.0',
    short_description: 'PR merge approval from GitHub via decision table + approvals',
  });

  const results = {};
  try {
    if (ONLY !== 'devops') {
      await setCurrentApp(appId);
      Object.assign(results, await installMergeGate());
    }
    step('DevOps Change Velocity (reuse existing GitHub tool, new app, new repo)');
    if (globalScope) await setCurrentApp(globalScope.sys_id);
    try {
      results.devops = await runServerScript('DevOps CV app', devopsScript(), 'merge_gate_installer.devops_log');
    } catch (e) {
      log(`  !! DevOps CV part not completed: ${e.message}`);
      log('     The merge gate itself is installed. Fix the cause above and re-run with --only devops.');
    }
  } finally {
    step('Restore current application preference');
    if (prevAppPref !== null) await setCurrentApp(prevAppPref);
    else if (globalScope) await setCurrentApp(globalScope.sys_id);
  }

  step('Done');
  if (results.apiPath) {
    log(`  API:  POST ${INSTANCE}${results.apiPath}/merge-requests`);
    log(`  User: svc_merge_gate`);
    if (results.password && !WITH_GH) log(`  Password (shown once, store it as GitHub secret SN_MERGE_GATE_PASSWORD): ${results.password}`);
  }
  if (!GH_TOKEN && ONLY !== 'devops') log('  !! GITHUB_STATUS_TOKEN not set: ServiceNow cannot set commit statuses until you put a token in credential "GitHub merge gate token".');

  if (WITH_GH && results.password) {
    step(`GitHub secrets on ${REPO}`);
    for (const [k, v] of [['SN_INSTANCE_URL', INSTANCE], ['SN_MERGE_GATE_USER', 'svc_merge_gate'], ['SN_MERGE_GATE_PASSWORD', results.password]]) {
      if (DRY) { log(`  [dry] gh secret set ${k}`); continue; }
      const r = spawnSync('gh', ['secret', 'set', k, '--repo', REPO], { input: v, encoding: 'utf8' });
      log(r.status === 0 ? `  set ${k}` : `  !! gh secret set ${k} failed: ${r.stderr}`);
    }
  }
}

async function installMergeGate() {
  step('Groups, role, integration user');
  const grp = {};
  for (const [k, name, desc] of [
    ['approvers', 'Patch Relay Change Approvers', 'Merge/change approvers - Patch Relay'],
    ['cab', 'Auto-Change CAB', 'CAB lane for Auto-Change'],
    ['platform', 'DevOps Platform Approvers', 'Approves changes to CI/CD workflows and infrastructure code'],
  ]) {
    grp[k] = await upsert('sys_user_group', `name=${name}`, { name, description: desc, manager: me }, { createOnly: true });
    await upsert('sys_user_grmember', `group=${grp[k]}^user=${me}`, { group: grp[k], user: me }, { createOnly: true });
  }
  const role = await upsert('sys_user_role', `name=${SCOPE}.integration`, { name: `${SCOPE}.integration`, description: 'Can call the Merge Gate REST API' });
  const password = randomBytes(18).toString('base64url') + '#9a';
  const svc = await upsert('sys_user', 'user_name=svc_merge_gate', {
    user_name: 'svc_merge_gate', first_name: 'Merge Gate', last_name: 'Integration', active: 'true',
    web_service_access_only: 'true', user_password: password, password_needs_reset: 'false',
  }, { displayValue: true });
  await upsert('sys_user_has_role', `user=${svc}^role=${role}`, { user: svc, role }, { createOnly: true });

  step('Table');
  const task = await findOne('sys_db_object', 'name=task');
  await upsert('sys_db_object', `name=${TABLE}`, {
    name: TABLE, label: 'Merge Request', super_class: task ? task.sys_id : '', is_extendable: 'false',
    create_access_controls: 'true', live_feed_enabled: 'true',
  }, { createOnly: true });
  await upsert('sys_number', `category=${TABLE}`, { category: TABLE, prefix: 'MRQ', number: '1000', maximum_digits: '7' }, { createOnly: true });
  await upsert('sys_dictionary_override', `name=${TABLE}^element=number`, {
    name: TABLE, element: 'number', default_value_override: 'true', default_value: 'javascript:getNextObjNumberPadded();',
  }, { createOnly: true });

  const cols = [
    ['repo', 'Repository', 'string', 200], ['pr_number', 'PR number', 'integer'], ['pr_url', 'PR URL', 'url', 1024],
    ['run_url', 'Pipeline run URL', 'url', 1024], ['head_sha', 'Head SHA', 'string', 40], ['base_branch', 'Base branch', 'string', 255],
    ['head_branch', 'Head branch', 'string', 255], ['author', 'Author', 'string', 100], ['labels', 'Labels', 'string', 1000],
    ['paths_changed', 'Paths changed', 'string', 4000], ['files_count', 'Files changed', 'integer'],
    ['risk', 'Risk', 'choice', 40], ['approval_mode', 'Approval mode', 'choice', 40],
    ['approver_group', 'Approver group', 'reference', 32, 'sys_user_group'],
    ['secondary_group', 'Secondary approver group', 'reference', 32, 'sys_user_group'],
    ['decision_trace', 'Decision trace', 'string', 4000], ['gh_status', 'GitHub status sent', 'string', 40],
    ['gh_status_http', 'GitHub status HTTP', 'integer'], ['idempotency_key', 'Idempotency key', 'string', 300],
  ];
  for (const [element, label, type, max, ref] of cols) {
    const v = { name: TABLE, element, column_label: label, internal_type: type === 'choice' ? 'string' : type };
    if (max) v.max_length = String(max);
    if (type === 'choice') v.choice = '3';
    if (ref) v.reference = ref;
    if (element === 'idempotency_key') v.unique = 'true';
    await upsert('sys_dictionary', `name=${TABLE}^element=${element}`, v, { createOnly: true });
  }
  const choices = {
    risk: [['low', 'Low'], ['moderate', 'Moderate'], ['high', 'High']],
    approval_mode: [['pending', 'Pending decision'], ['auto', 'Auto-approve'], ['group', 'Group approval'], ['deny', 'Deny']],
  };
  for (const [element, list] of Object.entries(choices)) {
    for (const [i, [value, label]] of list.entries()) {
      await upsert('sys_choice', `name=${TABLE}^element=${element}^value=${value}`,
        { name: TABLE, element, value, label, sequence: String((i + 1) * 100), language: 'en' }, { createOnly: true });
    }
  }

  step('GitHub connection alias (commit statuses)');
  const alias = await upsert('sys_alias', `id=${SCOPE}.GitHub`, {
    name: 'GitHub', id: `${SCOPE}.GitHub`, type: 'connection', connection_type: 'http_connection', multiple_connections: 'false',
  }, { createOnly: true });
  const cred = await upsert('api_key_credentials', 'name=GitHub merge gate token', {
    name: 'GitHub merge gate token', active: 'true', ...(GH_TOKEN ? { api_key: GH_TOKEN } : {}),
  }, { displayValue: true });
  await upsert('http_connection', 'name=GitHub API (merge gate)', {
    name: 'GitHub API (merge gate)', connection_alias: alias, connection_url: 'https://api.github.com', credential: cred, active: 'true',
  });

  step('Properties');
  const props = [
    ['github_alias_sys_id', alias, 'string', 'sys_id of the HTTP connection alias holding the GitHub token'],
    ['fallback_group_sys_id', grp.approvers, 'string', 'Group used when the decision table returns no match (fail closed)'],
    ['allowed_repos', REPO, 'string', 'Comma-separated owner/repo allowed to call the API. Empty = any.'],
    ['decide_in_api', 'true', 'boolean', 'true: the REST API runs the decision table'],
    ['approval_engine', 'script', 'string', 'script: approvals requested by MergeGateUtil; flow: by the Merge Request Approval flow'],
    ['status_context', 'servicenow/approval', 'string', 'Commit status context set on GitHub'],
    ['decision_table_sys_id', '', 'string', 'sys_id of the Merge Gate Policy decision table'],
  ];
  for (const [n, value, type, description] of props) {
    const name = `${SCOPE}.${n}`;
    // never blank an existing decision table id on re-run
    await upsert('sys_properties', `name=${name}`, { name, value, type, description }, { createOnly: n === 'decision_table_sys_id' });
  }

  step('Script include, business rules');
  await upsert('sys_script_include', `api_name=${SCOPE}.MergeGateUtil`, {
    name: 'MergeGateUtil', api_name: `${SCOPE}.MergeGateUtil`, access: 'package_private', active: 'true',
    client_callable: 'false', script: src('servicenow/script_includes/MergeGateUtil.js'),
  });
  await upsert('sys_script', `name=Merge Request - GitHub status callback^collection=${TABLE}`, {
    name: 'Merge Request - GitHub status callback', collection: TABLE, when: 'async', order: '200',
    action_insert: 'true', action_update: 'true', advanced: 'true', active: 'true',
    condition: "current.approval.changes() || current.operation() == 'insert'",
    script: src('servicenow/business_rules/merge_request_github_callback.js'),
  });
  await upsert('sys_script', 'name=Merge Request - approver rollup^collection=sysapproval_approver', {
    name: 'Merge Request - approver rollup', collection: 'sysapproval_approver', when: 'after', order: '100',
    action_update: 'true', advanced: 'true', active: 'true',
    condition: `current.state.changes() && current.source_table == '${TABLE}'`,
    script: src('servicenow/business_rules/approver_rollup.js'),
  });

  step('Scripted REST API');
  const ws = await upsert('sys_ws_definition', 'service_id=merge_gate', {
    name: 'Merge Gate', service_id: 'merge_gate', active: 'true',
    consumes: 'application/json', produces: 'application/json',
  });
  for (const [name, method, script] of [
    ['Create merge request', 'POST', 'servicenow/rest_api/post_merge_request.js'],
    ['Get merge request', 'GET', 'servicenow/rest_api/get_merge_request.js'],
  ]) {
    await upsert('sys_ws_operation', `web_service_definition=${ws}^http_method=${method}`, {
      web_service_definition: ws, name, http_method: method, relative_path: '/merge-requests',
      operation_script: src(script), requires_authentication: 'true', requires_acl_authorization: 'false',
      active: 'true', consumes: 'application/json', produces: 'application/json',
    });
  }
  const wsRec = await findOne('sys_ws_definition', `sys_id=${ws}`, 'base_uri');
  const apiPath = (wsRec && wsRec.base_uri) || `/api/${SCOPE}/merge_gate`;

  step('Decision table (server-side, sn_dt.DecisionTableAPI)');
  await runServerScript('Decision table', decisionTableScript(grp), `${SCOPE}.install_log`);

  return { apiPath, password };
}

/* ------------------------------------------------------------------ */
/* Server scripts                                                      */
/* ------------------------------------------------------------------ */
function decisionTableScript(grp) {
  const answer = (mode, rule, g1 = '', g2 = '') => [
    { name: 'u_approval_mode', value: mode }, { name: 'u_rule_name', value: rule },
    ...(g1 ? [{ name: 'u_approver_group', value: g1 }] : []), ...(g2 ? [{ name: 'u_secondary_group', value: g2 }] : []),
  ];
  const questions = [
    { condition: 'u_labelsLIKE,sn:block,^EQ', answer: answer('deny', 'R1 blocked by label') },
    { condition: 'u_base_branch!=main^EQ', answer: answer('auto', 'R2 non-main base') },
    { condition: 'u_paths_changedLIKE.github/workflows/^EQ', answer: answer('group', 'R3 pipeline change', grp.platform) },
    { condition: 'u_risk=high^EQ', answer: answer('group', 'R4 high risk', grp.approvers, grp.cab) },
    { condition: 'u_authorINrenovate[bot],dependabot[bot],snyk-bot^u_labelsLIKE,patch,^u_risk=low^EQ', answer: answer('auto', 'R5 bot patch low risk') },
    { condition: 'u_labelsLIKE,docs,^u_risk=low^EQ', answer: answer('auto', 'R6 docs only') },
    { condition: 'u_risk=moderate^EQ', answer: answer('group', 'R7 moderate risk', grp.approvers) },
    { condition: '', defaultAnswer: true, answer: answer('group', 'R8 default', grp.approvers) },
  ].map((q, i) => ({ active: true, defaultAnswer: false, order: (i + 1) * 100, ...q }));

  return `(function () {
  var LOG = [], status = 'done';
  function L(m) { LOG.push(String(m)); }
  function idOf(r) {
    if (!r) return '';
    if (r.record && r.record.getUniqueValue) return r.record.getUniqueValue();
    if (r.record) return String(r.record);
    return r.sys_id ? String(r.sys_id) : '';
  }
  try {
    var dt = new sn_dt.DecisionTableAPI();
    var NAME = 'Merge Gate Policy';
    var g = new GlideRecord('sys_decision');
    var id = g.get('name', NAME) ? g.getUniqueValue() : '';
    if (id) {
      L('decision table exists: ' + id + ' (rows not touched; delete it to rebuild)');
    } else {
      id = idOf(dt.createDecisionTable({ name: NAME, scope: '${appId}', accessibleFrom: 'public' }));
      if (!id && g.get('name', NAME)) id = g.getUniqueValue();
      if (!id) throw 'createDecisionTable returned no id';
      L('created decision table ' + id);
      var inputs = [['Repo','u_repo'],['Base branch','u_base_branch'],['Paths changed','u_paths_changed'],
                    ['Labels','u_labels'],['Author','u_author'],['Risk','u_risk']].map(function (x) {
        return { label: x[0], name: x[1], type: 'string', maxsize: 4000 };
      });
      var r1 = dt.createInputs(id, inputs);
      L('inputs: ' + (r1 && r1.errors && r1.errors.length ? JSON.stringify(r1.errors) : 'ok'));
      var r2 = dt.createAnswerElements(id, [
        { label: 'Approval mode', name: 'u_approval_mode', type: 'string', order: 100 },
        { label: 'Approver group', name: 'u_approver_group', type: 'reference', reference: 'sys_user_group', order: 200 },
        { label: 'Secondary group', name: 'u_secondary_group', type: 'reference', reference: 'sys_user_group', order: 300 },
        { label: 'Rule name', name: 'u_rule_name', type: 'string', order: 400 }
      ]);
      L('answer elements: ' + (r2 && r2.errors && r2.errors.length ? JSON.stringify(r2.errors) : 'ok'));
      var r3 = dt.createQuestions(id, ${JSON.stringify(questions)});
      L('rows: ' + (r3 && r3.errors && r3.errors.length ? JSON.stringify(r3.errors) : 'ok'));
    }
    gs.setProperty('${SCOPE}.decision_table_sys_id', id);
    var tests = [
      ['R5', { u_repo: 'a/b', u_base_branch: 'main', u_paths_changed: 'pom.xml', u_labels: ',patch,', u_author: 'renovate[bot]', u_risk: 'low' }],
      ['R4', { u_repo: 'a/b', u_base_branch: 'main', u_paths_changed: 'src/a.js', u_labels: ',,', u_author: 'luc', u_risk: 'high' }],
      ['R8', { u_repo: 'a/b', u_base_branch: 'main', u_paths_changed: 'src/a.js', u_labels: ',,', u_author: 'luc', u_risk: 'low' }]
    ];
    tests.forEach(function (t) {
      var res = dt.getDecision(id, t[1]);
      var re = res && res.result_elements;
      L('self-test expect ' + t[0] + ': ' + (re ? (re.u_rule_name ? re.u_rule_name.getValue() : '?') + ' / ' + (re.u_approval_mode ? re.u_approval_mode.getValue() : '?') : 'no match'));
    });
  } catch (e) { status = 'error'; L('ERROR ' + e); }
  gs.setProperty('${SCOPE}.install_log', JSON.stringify({ status: status, log: LOG }));
})();`;
}

function devopsScript() {
  return `(function () {
  var LOG = [], status = 'done';
  function L(m) { LOG.push(String(m)); }
  var TOOL_NAME = ${JSON.stringify(TOOL_NAME)}, APP_NAME = 'Patch Relay Merge Gate', REPO = ${JSON.stringify(REPO)};
  var REPO_SHORT = REPO.split('/')[1];
  function valid(t) { return new GlideRecord(t).isValid(); }
  function refField(table, target) {
    var d = new GlideRecord('sys_dictionary');
    d.addQuery('name', table); d.addQuery('internal_type', 'reference'); d.addQuery('reference', target);
    d.setLimit(1); d.query();
    return d.next() ? d.getValue('element') : '';
  }
  // Link an app to a repo/pipeline: direct reference if present, else any m2m table referencing both.
  function link(appId, table, id, label) {
    var f = refField(table, 'sn_devops_app');
    if (f) {
      var r = new GlideRecord(table);
      if (r.get(id)) { r.setValue(f, appId); r.update(); L('linked ' + label + ' via ' + table + '.' + f); return; }
    }
    var d = new GlideRecord('sys_dictionary');
    d.addQuery('internal_type', 'reference'); d.addQuery('reference', 'sn_devops_app'); d.query();
    while (d.next()) {
      var m2m = d.getValue('name'), other = refField(m2m, table);
      if (!other || m2m === table) continue;
      var x = new GlideRecord(m2m);
      x.addQuery(d.getValue('element'), appId); x.addQuery(other, id); x.query();
      if (!x.next()) { x.initialize(); x.setValue(d.getValue('element'), appId); x.setValue(other, id); x.insert(); }
      L('linked ' + label + ' via ' + m2m); return;
    }
    L('!! no link table found for ' + label + ': attach it to the app in DevOps workspace');
  }
  try {
    if (!valid('sn_devops_tool') || !valid('sn_devops_app')) throw 'DevOps Change Velocity is not installed';

    // 1. Reuse the existing GitHub tool (same connection)
    var tool = new GlideRecord('sn_devops_tool');
    if (TOOL_NAME) tool.addQuery('name', TOOL_NAME);
    else tool.addQuery('name', 'CONTAINS', 'GitHub');
    tool.query();
    var tools = [];
    while (tool.next()) tools.push({ id: tool.getUniqueValue(), name: tool.getValue('name') });
    if (tools.length !== 1) {
      throw (tools.length ? 'several GitHub tools: ' + tools.map(function (t) { return '"' + t.name + '"'; }).join(', ') : 'no GitHub tool found')
        + ' -> set DEVOPS_TOOL_NAME and re-run with --only devops';
    }
    var toolId = tools[0].id;
    L('reusing tool "' + tools[0].name + '" ' + toolId + '  (SN_ORCHESTRATION_TOOL_ID)');

    // 2. New application
    var app = new GlideRecord('sn_devops_app');
    if (!app.get('name', APP_NAME)) {
      app.initialize();
      app.setValue('name', APP_NAME);
      if (app.isValidField('description')) app.setValue('description', 'Patch Relay merge gate: PR approval + production change automation');
      var ba = new GlideRecord('cmdb_ci_business_app'), baf = refField('sn_devops_app', 'cmdb_ci_business_app');
      if (baf && ba.get('name', 'Patch Relay')) app.setValue(baf, ba.getUniqueValue());
      app.insert();
      L('created app "' + APP_NAME + '" ' + app.getUniqueValue());
    } else L('app exists "' + APP_NAME + '" ' + app.getUniqueValue());
    var appId = app.getUniqueValue();

    // 3. New repository under the same tool (must be discovered/tracked by the tool first)
    if (valid('sn_devops_repository')) {
      var rp = new GlideRecord('sn_devops_repository');
      var rtf = refField('sn_devops_repository', 'sn_devops_tool');
      if (rtf) rp.addQuery(rtf, toolId);
      rp.addQuery('name', 'CONTAINS', REPO_SHORT);
      rp.query();
      if (rp.next()) link(appId, 'sn_devops_repository', rp.getUniqueValue(), 'repository ' + rp.getValue('name'));
      else L('repository ' + REPO + ' not found under the tool yet -> DevOps workspace > tool > Discover/track it, then re-run --only devops');
    }

    // 4. Pipeline deploy-prod (exists after its first run / discovery)
    if (valid('sn_devops_pipeline')) {
      var pp = new GlideRecord('sn_devops_pipeline');
      var ptf = refField('sn_devops_pipeline', 'sn_devops_tool');
      if (ptf) pp.addQuery(ptf, toolId);
      pp.addQuery('name', 'CONTAINS', REPO_SHORT);
      pp.query();
      var n = 0;
      while (pp.next()) { link(appId, 'sn_devops_pipeline', pp.getUniqueValue(), 'pipeline ' + pp.getValue('name')); n++; }
      if (!n) L('no pipeline for ' + REPO_SHORT + ' yet -> push to main once (deploy-prod), then re-run --only devops');
    }
  } catch (e) { status = 'error'; L('ERROR ' + e); }
  gs.setProperty('merge_gate_installer.devops_log', JSON.stringify({ status: status, log: LOG }));
})();`;
}

main().catch((e) => {
  console.error('\nINSTALL FAILED: ' + e.message);
  process.exit(1);
});
