/*
 * Script Include: MergeGateUtil
 * Scope: x_coax_merge   Accessible from: This application scope only   Client callable: false
 *
 * - upsertFromPayload(): validates and stores the PR payload (idempotent on repo+PR+SHA),
 *   supersedes older records for the same PR, optionally runs the decision table.
 * - decide(): runs the "Merge Gate Policy" decision table with sn_dt.DecisionTableAPI.
 * - postCommitStatus(): sets the commit status on the PR head SHA through the GitHub REST API.
 */
var MergeGateUtil = Class.create();

MergeGateUtil.TABLE = 'x_coax_merge_request';

MergeGateUtil.prototype = {
    initialize: function () {
        this.decisionId  = gs.getProperty('x_coax_merge.decision_table_sys_id', '');
        this.aliasId     = gs.getProperty('x_coax_merge.github_alias_sys_id', '');
        this.fallbackGrp = gs.getProperty('x_coax_merge.fallback_group_sys_id', '');
        this.context     = gs.getProperty('x_coax_merge.status_context', 'servicenow/approval');
        this.decideInApi = gs.getProperty('x_coax_merge.decide_in_api', 'true') === 'true';
        this.engine      = gs.getProperty('x_coax_merge.approval_engine', 'script');   // script | flow
    },

    /* ------------------------------------------------------------------ */
    /* Validation                                                          */
    /* ------------------------------------------------------------------ */
    validate: function (p) {
        var errors = [];
        if (!p || typeof p !== 'object') return ['Body must be a JSON object'];
        if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(p.repo || '')) errors.push('repo must be owner/name');
        if (!(parseInt(p.pr_number, 10) > 0)) errors.push('pr_number must be a positive integer');
        if (!/^[0-9a-f]{40}$/.test(p.head_sha || '')) errors.push('head_sha must be a 40-char hex SHA');
        if (!p.base_branch) errors.push('base_branch is required');
        if (p.risk && ['low', 'moderate', 'high'].indexOf(p.risk) < 0) errors.push('risk must be low|moderate|high');

        var allowed = gs.getProperty('x_coax_merge.allowed_repos', '').trim();
        if (allowed && p.repo) {
            var list = allowed.split(',').map(function (s) { return s.trim().toLowerCase(); });
            if (list.indexOf(String(p.repo).toLowerCase()) < 0) errors.push('repo is not in x_coax_merge.allowed_repos');
        }
        return errors;
    },

    /* ------------------------------------------------------------------ */
    /* Create / reuse the record                                           */
    /* ------------------------------------------------------------------ */
    upsertFromPayload: function (p) {
        var key = [String(p.repo).toLowerCase(), p.pr_number, p.head_sha].join('#');
        var labels = (p.labels || []).join(',');
        var paths = (p.paths_changed || []);

        var gr = new GlideRecord(MergeGateUtil.TABLE);
        if (gr.get('idempotency_key', key)) {
            // Same commit: refresh labels/risk only if still waiting (a label change can re-route)
            if (gr.getValue('approval') === 'requested' || gr.getValue('approval_mode') === 'pending') {
                var labelsChanged = gr.getValue('labels') !== labels || gr.getValue('risk') !== (p.risk || 'low');
                if (labelsChanged && p.event && p.event.indexOf('label') === 0) {
                    // Re-decide on label change by superseding and recreating
                    this._cancel(gr, 'Superseded: labels changed');
                    gr.setValue('idempotency_key', key + '#' + new GlideDateTime().getNumericValue());
                    gr.update();
                    return this._create(p, key, labels, paths);
                }
            }
            return { gr: gr, created: false };
        }
        return this._create(p, key, labels, paths);
    },

    _create: function (p, key, labels, paths) {
        this._supersedeOlder(p.repo, p.pr_number, p.head_sha);

        var gr = new GlideRecord(MergeGateUtil.TABLE);
        gr.initialize();
        gr.setValue('short_description', ('[' + p.repo + '#' + p.pr_number + '] ' + (p.title || '')).substring(0, 160));
        gr.setValue('description', 'Merge request from GitHub.\nPR: ' + (p.pr_url || '') + '\nRun: ' + (p.run_url || ''));
        gr.setValue('repo', p.repo);
        gr.setValue('pr_number', p.pr_number);
        gr.setValue('pr_url', p.pr_url || '');
        gr.setValue('run_url', p.run_url || '');
        gr.setValue('head_sha', p.head_sha);
        gr.setValue('base_branch', p.base_branch);
        gr.setValue('head_branch', p.head_branch || '');
        gr.setValue('author', p.author || '');
        gr.setValue('labels', labels);
        gr.setValue('paths_changed', paths.join('\n').substring(0, 3990));
        gr.setValue('files_count', paths.length);
        gr.setValue('risk', p.risk || 'low');
        gr.setValue('approval_mode', 'pending');
        gr.setValue('approval', 'not requested');
        gr.setValue('idempotency_key', key);

        if (this.decideInApi) this.applyDecision(gr, this.decide(gr));

        gr.insert();   // flow (if used) triggers on create and reads approval_mode
        if (this.decideInApi && this.engine === 'script' && gr.getValue('approval_mode') === 'group') {
            this.requestApprovals(gr);
        }
        return { gr: gr, created: true };
    },

    /* ------------------------------------------------------------------ */
    /* Script approval engine (x_coax_merge.approval_engine = script)      */
    /* Same result as Flow "Ask for Approval": anyone in each group.       */
    /* ------------------------------------------------------------------ */
    _requiredGroups: function (gr) {
        return [gr.getValue('approver_group'), gr.getValue('secondary_group')].filter(function (g) { return !!g; });
    },

    _members: function (groupId) {
        var ids = [];
        var m = new GlideRecord('sys_user_grmember');
        m.addQuery('group', groupId);
        m.addQuery('user.active', true);
        m.query();
        while (m.next()) ids.push(m.getValue('user'));
        return ids;
    },

    requestApprovals: function (gr) {
        var seen = {}, count = 0, self = this;
        this._requiredGroups(gr).forEach(function (g) {
            self._members(g).forEach(function (u) {
                if (seen[u]) return;
                seen[u] = true;
                var ap = new GlideRecord('sysapproval_approver');
                ap.initialize();
                ap.setValue('approver', u);
                ap.setValue('source_table', MergeGateUtil.TABLE);
                ap.setValue('document_id', gr.getUniqueValue());
                ap.setValue('sysapproval', gr.getUniqueValue());
                ap.setValue('state', 'requested');
                ap.insert();
                count++;
            });
        });
        if (!count) {
            gr.work_notes = 'No active members in the approver group(s): nobody can approve this merge request.';
            gr.update();
        }
        return count;
    },

    /* Called by the business rule on sysapproval_approver when a state changes */
    rollup: function (docId) {
        var gr = new GlideRecord(MergeGateUtil.TABLE);
        if (!gr.get(docId) || gr.getValue('approval') !== 'requested') return;

        var approvedBy = [], rejected = false;
        var ap = new GlideRecord('sysapproval_approver');
        ap.addQuery('document_id', docId);
        ap.query();
        while (ap.next()) {
            if (ap.getValue('state') === 'rejected') rejected = true;
            if (ap.getValue('state') === 'approved') approvedBy.push(ap.getValue('approver'));
        }

        var self = this, outcome = '';
        if (rejected) outcome = 'rejected';
        else {
            var allOk = this._requiredGroups(gr).every(function (g) {
                var members = self._members(g);
                return approvedBy.some(function (u) { return members.indexOf(u) >= 0; });
            });
            if (allOk) outcome = 'approved';
        }
        if (!outcome) return;

        var open = new GlideRecord('sysapproval_approver');
        open.addQuery('document_id', docId);
        open.addQuery('state', 'requested');
        open.query();
        while (open.next()) { open.setValue('state', 'not_required'); open.update(); }

        gr.setValue('approval', outcome);
        gr.setValue('state', outcome === 'approved' ? 3 : 4);   // Closed Complete / Closed Incomplete
        gr.setValue('active', false);
        gr.update();   // -> callback business rule posts the GitHub status
    },

    _supersedeOlder: function (repo, pr, sha) {
        var old = new GlideRecord(MergeGateUtil.TABLE);
        old.addQuery('repo', repo);
        old.addQuery('pr_number', pr);
        old.addQuery('head_sha', '!=', sha);
        old.addQuery('active', true);
        old.query();
        while (old.next()) this._cancel(old, 'Superseded by a newer commit');
    },

    _cancel: function (gr, reason) {
        var ap = new GlideRecord('sysapproval_approver');
        ap.addQuery('document_id', gr.getUniqueValue());
        ap.addQuery('state', 'requested');
        ap.query();
        while (ap.next()) { ap.setValue('state', 'cancelled'); ap.update(); }

        gr.setValue('approval', 'cancelled');
        gr.setValue('state', 4);            // Closed Incomplete
        gr.setValue('active', false);
        gr.work_notes = reason;
        gr.update();
    },

    /* ------------------------------------------------------------------ */
    /* Decision table                                                      */
    /* ------------------------------------------------------------------ */
    buildInputs: function (gr) {
        // Decision Builder prefixes input names with u_
        return {
            u_repo:          gr.getValue('repo') || '',
            u_base_branch:   gr.getValue('base_branch') || '',
            u_paths_changed: gr.getValue('paths_changed') || '',
            u_labels:        ',' + (gr.getValue('labels') || '') + ',',   // wrapped so "contains ,patch," is exact
            u_author:        gr.getValue('author') || '',
            u_risk:          gr.getValue('risk') || 'low'
        };
    },

    decide: function (gr) {
        var out = { mode: 'group', group: this.fallbackGrp, secondary: '', rule: 'fallback (no decision)' };
        if (!this.decisionId) { out.rule = 'fallback (x_coax_merge.decision_table_sys_id not set)'; return out; }
        try {
            var inputs = this.buildInputs(gr);
            var list = new sn_dt.DecisionTableAPI().getDecisions(this.decisionId, inputs) || [];
            if (!list.length) { out.rule = 'R8 default (no specific row matched)'; out.inputs = inputs; return out; }
            // In a scoped app, result_elements is a wrapper that evaluates as falsy and whose
            // elements return null from getValue(): never test it with `!` or `||`, read values with String().
            var re = list[0].result_elements;
            if (re === undefined || re === null) re = {};
            var val = function (k) {
                var v = re[k];
                if (v === undefined || v === null) return '';
                var str = String(v);
                if (!str && typeof v.getValue === 'function') str = String(v.getValue() || '');
                return str;
            };
            out.mode      = val('u_approval_mode') || 'group';
            out.group     = val('u_approver_group');
            out.secondary = val('u_secondary_group');
            out.rule      = val('u_rule_name') || 'matched';
            if (out.mode === 'group' && !out.group) { out.group = this.fallbackGrp; out.rule += ' (no group returned, fallback)'; }
            out.inputs = inputs;
        } catch (e) {
            gs.error('[MergeGate] decision failed: ' + e);
            out.rule = 'fallback (error: ' + e + ')';
        }
        return out;
    },

    applyDecision: function (gr, d) {
        gr.setValue('approval_mode', d.mode);
        gr.setValue('approver_group', d.mode === 'group' ? d.group : '');
        gr.setValue('secondary_group', d.mode === 'group' ? d.secondary : '');
        gr.setValue('decision_trace', JSON.stringify(d).substring(0, 3990));
        if (d.mode === 'auto') gr.setValue('approval', 'approved');
        else if (d.mode === 'deny') gr.setValue('approval', 'rejected');
        else gr.setValue('approval', 'requested');
    },

    /* ------------------------------------------------------------------ */
    /* GitHub commit status                                                */
    /* ------------------------------------------------------------------ */
    stateFor: function (gr) {
        switch (gr.getValue('approval')) {
            case 'approved':  return { state: 'success', text: 'Approved in ServiceNow (' + gr.getValue('number') + ')' };
            case 'rejected':  return { state: 'failure', text: (gr.getValue('approval_mode') === 'deny' ? 'Denied by policy' : 'Rejected in ServiceNow') + ' (' + gr.getValue('number') + ')' };
            case 'cancelled': return { state: 'error',   text: 'Cancelled/superseded (' + gr.getValue('number') + ')' };
            default:          return { state: 'pending', text: 'Awaiting approval (' + gr.getValue('number') + ')' };
        }
    },

    postCommitStatus: function (gr) {
        var s = this.stateFor(gr);
        var conn = new sn_cc.ConnectionInfoProvider().getConnectionInfo(this.aliasId);
        if (!conn) { gs.error('[MergeGate] connection alias not found: ' + this.aliasId); return -1; }
        var base = (conn.getAttribute('connection_url') || 'https://api.github.com').replace(/\/$/, '');
        var token = conn.getCredentialAttribute('api_key');

        var rm = new sn_ws.RESTMessageV2();
        rm.setHttpMethod('post');
        rm.setEndpoint(base + '/repos/' + gr.getValue('repo') + '/statuses/' + gr.getValue('head_sha'));
        rm.setRequestHeader('Authorization', 'Bearer ' + token);
        rm.setRequestHeader('Accept', 'application/vnd.github+json');
        rm.setRequestHeader('X-GitHub-Api-Version', '2022-11-28');
        rm.setRequestHeader('Content-Type', 'application/json');
        rm.setRequestBody(JSON.stringify({
            state: s.state,
            context: this.context,
            description: s.text.substring(0, 140),
            target_url: gs.getProperty('glide.servlet.uri') + 'nav_to.do?uri=' + MergeGateUtil.TABLE + '.do?sys_id=' + gr.getUniqueValue()
        }));
        rm.setHttpTimeout(15000);

        var code = -1;
        try {
            var res = rm.execute();
            code = res.getStatusCode();
            if (code >= 300) gs.error('[MergeGate] GitHub status ' + code + ': ' + res.getBody());
        } catch (e) {
            gs.error('[MergeGate] GitHub call failed: ' + e);
        }
        return { state: s.state, http: code };
    },

    type: 'MergeGateUtil'
};
