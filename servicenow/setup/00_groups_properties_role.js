/*
 * Groups, system properties, role and integration user for the merge gate.
 * Run: Scripts - Background, as admin, scope = Merge Gate (x_coax_merge).
 * Groups reuse the Patch Relay demo groups if they already exist.
 * Idempotent.
 */
(function () {
    var log = [];
    var admin = gs.getUserID();

    function findOrCreate(table, query, values) {
        var gr = new GlideRecord(table);
        for (var k in query) gr.addQuery(k, query[k]);
        gr.setLimit(1); gr.query();
        var exists = gr.next();
        if (!exists) { gr.initialize(); for (var q in query) gr.setValue(q, query[q]); }
        for (var f in (values || {})) gr.setValue(f, values[f]);
        var id = exists ? (gr.update(), gr.getUniqueValue()) : gr.insert();
        log.push((exists ? 'ok      ' : 'created ') + table + ' ' + JSON.stringify(query));
        return id;
    }

    // ---- Approver groups used by the decision table ----
    var groups = {
        approvers: findOrCreate('sys_user_group', { name: 'Patch Relay Change Approvers' }, { manager: admin }),
        cab:       findOrCreate('sys_user_group', { name: 'Auto-Change CAB' }, { manager: admin }),
        platform:  findOrCreate('sys_user_group', { name: 'DevOps Platform Approvers' }, { manager: admin, description: 'Approves changes to CI/CD workflows and infrastructure code' })
    };
    for (var g in groups) findOrCreate('sys_user_grmember', { group: groups[g], user: admin });

    // ---- Properties ----
    function prop(name, value, type, desc) {
        findOrCreate('sys_properties', { name: name }, { value: value, type: type || 'string', description: desc });
    }
    prop('x_coax_merge.decision_table_sys_id', '', 'string', 'sys_id of the "Merge Gate Policy" decision table (sys_decision)');
    prop('x_coax_merge.github_alias_sys_id', '', 'string', 'sys_id of the HTTP connection alias holding the GitHub token (sys_alias)');
    prop('x_coax_merge.fallback_group_sys_id', groups.approvers, 'string', 'Group used when the decision table returns no match (fail closed)');
    prop('x_coax_merge.allowed_repos', 'luc289/patch-relay-merge-gate', 'string', 'Comma-separated owner/repo allowed to call the API. Empty = any.');
    prop('x_coax_merge.decide_in_api', 'true', 'boolean', 'true: the REST API runs the decision table and stores the outcome; the flow only reads it. false: the flow runs Make a decision.');
    prop('x_coax_merge.status_context', 'servicenow/approval', 'string', 'Commit status context set on GitHub');

    // ---- Role for the integration user ----
    var role = findOrCreate('sys_user_role', { name: 'x_coax_merge.integration' }, { description: 'Can call the Merge Gate Scripted REST API' });

    // ---- Integration user (set the password in the UI, then store it as a GitHub secret) ----
    var u = findOrCreate('sys_user', { user_name: 'svc_merge_gate' }, {
        first_name: 'Merge Gate', last_name: 'Integration',
        web_service_access_only: true, internal_integration_user: true, active: true
    });
    findOrCreate('sys_user_has_role', { user: u, role: role });

    gs.print(log.join('\n'));
    gs.print('\nNext: set a password on svc_merge_gate, then build the decision table and paste its sys_id into x_coax_merge.decision_table_sys_id');
})();
