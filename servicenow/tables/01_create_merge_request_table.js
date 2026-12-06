/*
 * Creates table x_coax_merge_request (extends task) + its columns, choices and number prefix.
 *
 * Run: System Definition > Scripts - Background, as admin,
 *      with the application scope picker set to "Merge Gate" (x_coax_merge).
 *      Create the scoped app first in Studio / App Engine Studio: name "Merge Gate", scope x_coax_merge.
 * Idempotent: existing table/columns are left alone.
 *
 * If your instance blocks table creation from script, create the same table in Studio
 * using the column list below (it is the spec).
 */
(function () {
    var TABLE = 'x_coax_merge_request';
    var log = [];

    // ---- Table ----
    var t = new GlideRecord('sys_db_object');
    if (!t.get('name', TABLE)) {
        var task = new GlideRecord('sys_db_object');
        task.get('name', 'task');
        t.initialize();
        t.setValue('name', TABLE);
        t.setValue('label', 'Merge Request');
        t.setValue('super_class', task.getUniqueValue());
        t.setValue('is_extendable', false);
        t.setValue('create_access_controls', true);
        t.setValue('live_feed_enabled', true);
        t.insert();
        log.push('created table ' + TABLE);
    } else {
        log.push('table exists ' + TABLE);
    }

    // ---- Number prefix MRQ0001000 ----
    var n = new GlideRecord('sys_number');
    if (!n.get('category', TABLE)) {
        n.initialize();
        n.setValue('category', TABLE);
        n.setValue('prefix', 'MRQ');
        n.setValue('number', 1000);
        n.setValue('maximum_digits', 7);
        n.insert();
        log.push('created number prefix MRQ');
    }
    var numDict = new GlideRecord('sys_dictionary');
    numDict.addQuery('name', TABLE); numDict.addQuery('element', 'number'); numDict.query();
    if (!numDict.next()) {
        // Inherited "number" needs a default on the child table
        var o = new GlideRecord('sys_dictionary_override');
        o.addQuery('name', TABLE); o.addQuery('element', 'number'); o.query();
        if (!o.next()) {
            o.initialize();
            o.setValue('name', TABLE);
            o.setValue('element', 'number');
            o.setValue('default_value_override', true);
            o.setValue('default_value', 'javascript:getNextObjNumberPadded();');
            o.insert();
            log.push('created number default override');
        }
    }

    // ---- Columns ----
    // [element, label, type, max_length, reference]
    var cols = [
        ['repo',            'Repository',        'string',     200],
        ['pr_number',       'PR number',         'integer'],
        ['pr_url',          'PR URL',            'url',        1024],
        ['run_url',         'Pipeline run URL',  'url',        1024],
        ['head_sha',        'Head SHA',          'string',     40],
        ['base_branch',     'Base branch',       'string',     255],
        ['head_branch',     'Head branch',       'string',     255],
        ['author',          'Author',            'string',     100],
        ['labels',          'Labels',            'string',     1000],
        ['paths_changed',   'Paths changed',     'string',     4000],
        ['files_count',     'Files changed',     'integer'],
        ['risk',            'Risk',              'choice',     40],
        ['approval_mode',   'Approval mode',     'choice',     40],
        ['approver_group',  'Approver group',    'reference',  32, 'sys_user_group'],
        ['secondary_group', 'Secondary approver group', 'reference', 32, 'sys_user_group'],
        ['decision_trace',  'Decision trace',    'string',     4000],
        ['gh_status',       'GitHub status sent','string',     40],
        ['gh_status_http',  'GitHub status HTTP','integer'],
        ['idempotency_key', 'Idempotency key',   'string',     300]
    ];
    cols.forEach(function (c) {
        var d = new GlideRecord('sys_dictionary');
        d.addQuery('name', TABLE); d.addQuery('element', c[0]); d.query();
        if (d.next()) return;
        d.initialize();
        d.setValue('name', TABLE);
        d.setValue('element', c[0]);
        d.setValue('column_label', c[1]);
        d.setValue('internal_type', c[2] === 'choice' ? 'string' : c[2]);
        if (c[3]) d.setValue('max_length', c[3]);
        if (c[2] === 'choice') d.setValue('choice', 3);       // dropdown without --None--
        if (c[4]) d.setValue('reference', c[4]);
        if (c[0] === 'idempotency_key') d.setValue('unique', true);
        d.insert();
        log.push('created column ' + c[0]);
    });

    // ---- Choices ----
    function choices(element, list) {
        list.forEach(function (v, i) {
            var ch = new GlideRecord('sys_choice');
            ch.addQuery('name', TABLE); ch.addQuery('element', element); ch.addQuery('value', v[0]); ch.query();
            if (ch.next()) return;
            ch.initialize();
            ch.setValue('name', TABLE); ch.setValue('element', element);
            ch.setValue('value', v[0]); ch.setValue('label', v[1]);
            ch.setValue('sequence', (i + 1) * 100); ch.setValue('language', 'en');
            ch.insert();
        });
    }
    choices('risk', [['low', 'Low'], ['moderate', 'Moderate'], ['high', 'High']]);
    choices('approval_mode', [['pending', 'Pending decision'], ['auto', 'Auto-approve'], ['group', 'Group approval'], ['deny', 'Deny']]);

    gs.info('[MergeGate] table setup:\n' + log.join('\n'));
    gs.print(log.join('\n'));
})();
