// Classic page adapter for the shared launch command generator.
(function (root) {
    'use strict';
    var core = typeof module !== 'undefined' && module.exports ? require('../shared/launch-command.js') : root.NPSLaunch;
    var { defaultForm, normalize, outputs, validate, serverDocker, NPC_IMAGE, CARRIERS, SCHEDULERS, list, trim, isWS, isHTTP, usesALPN, accountType, proxyType, httpOptions, kindOptions, prepare, newPath, newAccess, effective, listenIP, serverDials, programOf, DEFAULT_SUBPROTOCOL } = core;
    function esc(v) {
        return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function rowContext(base, kind, row) {
        var ctx = {carriers: base.carriers, primary: base.primary, bin: base.bin, kind: kind};
        if (kind === 'client') ctx.vkey = row.VerifyKey;
        else {
            ctx.vkey = base.visitor || (row.Client && row.Client.VerifyKey) || '';
            ctx.visitorKey = !!base.visitor;
            ctx.password = row.Password;
            ctx.noRelay = !!row.NoRelay;
            ctx.defaultTarget = row.Target && trim(row.Target.TargetStr).split('\n')[0];
            ctx.localProxy = !!(row.Target && row.Target.LocalProxy);
        }
        return prepare(ctx);
    }

    function pathOf(kind) { return kind === 'client' ? 'client' : 'index'; }

    // detail is the command of a list row: the default, until fill has the saved form.
    function detail(base, kind, row) {
        var ctx = rowContext(base, kind, row);
        return '<div class="lg-detail"><code class="lg-detail-cmd" tabindex="0" data-launch-cmd="1" onclick="oCopy(this)">' + esc(outputs(defaultForm(ctx), ctx).one) + '</code>'
            + '<div class="lg-detail-actions">'
            + '<button type="button" class="btn btn-outline btn-primary btn-xs" onclick="oCopy($(this).closest(\'.lg-detail\').find(\'[data-launch-cmd]\')[0])"><span langtag="lg-copy"></span></button>'
            + '<a class="btn btn-outline btn-primary btn-xs" href="' + esc(base.base) + '/' + pathOf(kind) + '/launch?id=' + row.Id + '"><span langtag="lg-edit"></span></a>'
            + '</div></div>';
    }

    function fill(base, kind, row, $el) {
        if (!row.HasLaunch) return;
        $.post(base.base + '/' + pathOf(kind) + '/launchform', {id: row.Id}, function (res) {
            if (!res || !res.data) return;
            var ctx = rowContext(base, kind, row);
            $el.find('[data-launch-cmd]').text(outputs(normalize(res.data, ctx), ctx).one);
        });
    }

    // The page.
    function field(label, inner, at) {
        return '<div class="lg-field"><label class="control-label font-bold"><span langtag="' + label + '"></span></label>' + inner
            + '<div class="text-danger small" data-err="' + (at || '') + '"></div></div>';
    }
    function input(bind, value, placeholder, type) {
        return '<input class="form-control" type="' + (type || 'text') + '" data-bind="' + bind + '" value="' + esc(value) + '"' + (placeholder ? ' placeholder="' + esc(placeholder) + '"' : '') + '>';
    }
    function select(bind, value, options) {
        return '<select class="form-control" data-bind="' + bind + '">' + options.map(function (o) {
            var v = o[0], lang = o[1];
            return '<option value="' + esc(v) + '"' + (v === value ? ' selected' : '') + (lang ? ' langtag="' + lang + '">' : '>' + esc(o[2] != null ? o[2] : v)) + '</option>';
        }).join('') + '</select>';
    }
    function boolSelect(bind, value) {
        return '<select class="form-control" data-type="bool" data-bind="' + bind + '">'
            + '<option value="false" langtag="word-no"' + (value ? '' : ' selected') + '></option><option value="true" langtag="word-yes"' + (value ? ' selected' : '') + '></option></select>';
    }
    function hint(lang) { return '<div class="small text-muted" langtag="' + lang + '"></div>'; }
    function numField(bind, value, at, label, ph, min, hintLang) {
        return field(label, '<input class="form-control" type="number" step="1"' + (min != null ? ' min="' + min + '"' : '') + ' data-bind="' + bind + '" value="' + esc(value) + '"' + (ph ? ' placeholder="' + esc(ph) + '"' : '') + '>'
            + (hintLang ? hint(hintLang) : ''), at);
    }
    // checks is a field of fixed values to tick; the value is the comma list of the
    // ticked ones in the order they were ticked. Values the page does not offer but
    // the form holds stay in view, so that they can be unticked.
    function checks(bind, value, options, at, label, hintLang) {
        var chosen = list(value), all = options.concat(chosen.filter(function (v) { return options.indexOf(v) < 0; }));
        return '<div class="lg-field lg-wide lg-checks" data-multi="' + bind + '"><div class="control-label font-bold"><span langtag="' + label + '"></span></div><div>'
            + all.map(function (v) { return '<label><input type="checkbox" data-multi-value="' + esc(v) + '"' + (chosen.indexOf(v) >= 0 ? ' checked' : '') + '> ' + esc(v) + '</label>'; }).join('')
            + '</div><div class="small text-muted"><span langtag="' + hintLang + '"></span> <b class="lg-order">' + esc(chosen.join(' → ')) + '</b></div>'
            + '<div class="text-danger small" data-err="' + at + '"></div></div>';
    }
    function langText(id, fallback) {
        var l = typeof languages !== 'undefined' && languages.content && languages.content[id];
        return (l && (l[languages.current] || l[languages['default']])) || fallback;
    }
    function textField(bind, value, at, label, ph) { return field(label, input(bind, value, ph), at); }

    function mount(rootEl, ctx) {
        prepare(ctx);
        var form = normalize(ctx.form, ctx);
        var open = new WeakMap();
        var $root = $(rootEl);

        function toolbar(kind, i, n) {
            var b = function (act, icon, lang, disabled) {
                return '<button type="button" class="btn btn-outline btn-secondary btn-xs" data-act="' + kind + '-' + act + '" data-i="' + i + '"' + (disabled ? ' disabled' : '') + '><i class="fa ' + icon + '" aria-hidden="true"></i><span class="sr-only" langtag="' + lang + '"></span></button> ';
            };
            return '<div class="lg-tools">' + b('up', 'fa-arrow-up', 'lg-up', i === 0) + b('down', 'fa-arrow-down', 'lg-down', i === n - 1) + b('del', 'fa-trash', 'lg-delete', false) + '</div>';
        }
        // advanced is the folded part of a card; what it is (kind, index) is on the
        // element, so that its state is kept for the object the card shows.
        function advanced(obj, kind, i, inner) { return '<details class="lg-adv" data-adv="' + kind + '" data-i="' + i + '"' + (open.get(obj) ? ' open' : '') + '><summary><span langtag="lg-advanced"></span></summary><div class="lg-grid">' + inner + '</div></details>'; }

        function pathCard(p, i) {
            var d = ctx._def[p.carrier] || {}, at = 'p' + i + '.', b = 'paths.' + i + '.', multi = form.paths.length > 1, c = p.carrier;
            // carriers the server listens on come first; the others need an address
            var on = CARRIERS.filter(function (x) { return ctx._def[x]; }), off = CARRIERS.filter(function (x) { return !ctx._def[x]; });
            var top = field('lg-carrier', '<select class="form-control" data-bind="' + b + 'carrier">' + on.concat(off).map(function (x) {
                return '<option value="' + x + '"' + (x === c ? ' selected' : '') + (ctx._def[x] ? '>' + x : ' langtag="lg-carrier-addr" langprefix="' + x + '">' + x) + '</option>';
            }).join('') + '</select>', at + 'carrier')
                + textField(b + 'addr', p.addr, at + 'addr', 'lg-addr', d.host || '')
                + textField(b + 'port', p.port, at + 'port', 'lg-port', d.port || '');
            var adv = '';
            if (isHTTP(c) || c === 'auto') adv += textField(b + 'path', p.path, at + 'path', 'lg-path', d.path || (c === 'auto' ? '' : '/ws'));
            if (usesALPN(c)) adv += plain(b + 'alpn', p.alpn, at + 'alpn', 'alpn', d.alpn || '');
            adv += plain(b + 'sni', p.sni, at + 'sni', 'sni') + plain(b + 'host', p.host, at + 'host', 'host');
            if (isHTTP(c)) adv += checks(b + 'http', p.http, httpOptions(c), at + 'http', 'lg-f-http', 'lg-hint-order') + plain(b + 'subprotocol', p.subprotocol, at + 'subprotocol', 'subprotocol', effective(p, ctx).subprotocol)
                + checks(b + 'kinds', p.kinds, kindOptions(c), at + 'kinds', 'lg-f-kinds', 'lg-hint-kinds');
            if (multi) adv += numField(b + 'tier', p.tier, at + 'tier', 'lg-f-tier', '0', null, 'lg-hint-tier');
            adv += numField(b + 'weight', p.weight, at + 'weight', 'lg-f-weight', '0', 0, 'lg-hint-weight') + numField(b + 'count', p.count, at + 'count', 'lg-f-count', '1', 1, 'lg-hint-count')
                + field('lg-f-dirs', dirsSelect(b + 'dirs', p) + hint('lg-hint-dirs'), at + 'dirs')
                + field('lg-standby', boolSelect(b + 'standby', p.standby) + hint('lg-hint-standby'), at + 'standby');
            return '<div class="lg-card">' + toolbar('path', i, form.paths.length) + '<div class="lg-grid">' + top + '</div>' + advanced(p, 'path', i, adv) + '</div>';
        }
        function dirsSelect(bind, p) {
            var v = trim(p.dirs), opts = [['', 'lg-dirs-bidi'], ['up', 'lg-dirs-up'], ['down', 'lg-dirs-down']];
            // http and https carry both directions only
            if (p.carrier === 'http' || p.carrier === 'https') opts = opts.slice(0, 1);
            else if (v && ['up', 'down'].indexOf(v) < 0) opts.push([v, '', v]);
            return select(bind, p.carrier === 'http' || p.carrier === 'https' ? '' : v, opts);
        }
        function plain(bind, value, at, name, ph) {
            return '<div class="lg-field"><label class="control-label font-bold">' + esc(name) + '</label>' + input(bind, value, ph) + '<div class="text-danger small" data-err="' + at + '"></div></div>';
        }
        function accessCard(a, i) {
            var at = 'a' + i + '.', b = 'access.' + i + '.', types = ['tcp', 'udp', 'tcp_udp', 'mixed', 'socks5', 'http'];
            if (form.os === 'linux') types.push('transparent');
            var top = field('lg-local-type', select(b + 'type', a.type, types.map(function (t) { return [t, '', t]; })), at + 'type')
                + textField(b + 'ip', a.ip, at + 'ip', 'lg-listen', '127.0.0.1')
                + textField(b + 'port', a.port, at + 'port', 'lg-port');
            if (ctx.kind !== 'tunnel') top += textField(b + 'key', a.key, at + 'key', 'lg-key');
            if (!proxyType(a.type)) {
                var ph = ctx.kind === 'tunnel' && ctx.defaultTarget ? langDefault() + ctx.defaultTarget : '';
                top += textField(b + 'target', a.target, at + 'target', 'lg-target', ph);
            }
            var modes = [['auto', 'lg-cm-auto'], ['relay', 'lg-cm-relay'], ['direct', 'lg-cm-direct']];
            if (ctx.noRelay && a.mode !== 'relay') modes.splice(1, 1);
            var adv = field('lg-conn-mode', select(b + 'mode', a.mode, modes) + (ctx.noRelay ? hint('lg-hint-norelay') : ''), at + 'mode')
                + (ctx.kind !== 'tunnel' || ctx.localProxy ? field('lg-local-proxy', boolSelect(b + 'local_proxy', a.local_proxy) + hint('lg-hint-local-proxy'), at + 'local_proxy') : '');
            if (accountType(a.type)) {
                adv += '<div class="lg-field lg-wide"><label class="control-label font-bold"><span langtag="lg-accounts"></span></label>'
                    + (a.auth || []).map(function (u, j) {
                        return '<div class="lg-account">' + input(b + 'auth.' + j + '.user', u.user, '') + input(b + 'auth.' + j + '.pass', u.pass, '', 'text')
                            + '<button type="button" class="btn btn-outline btn-secondary btn-xs" data-act="auth-del" data-i="' + i + '" data-j="' + j + '"><i class="fa fa-trash" aria-hidden="true"></i><span class="sr-only" langtag="lg-delete"></span></button></div><div class="text-danger small" data-err="' + at + 'auth' + j + '"></div>';
                    }).join('')
                    + '<button type="button" class="btn btn-outline btn-primary btn-xs" data-act="auth-add" data-i="' + i + '"><i class="fa fa-plus" aria-hidden="true"></i> <span langtag="lg-add-account"></span></button></div>';
            }
            return '<div class="lg-card">' + toolbar('access', i, form.access.length) + '<div class="lg-grid">' + top + '</div>'
                + '<div class="text-warning small" data-note="' + i + '"></div>' + advanced(a, 'access', i, adv) + '</div>';
        }
        function langDefault() { return langText('lg-default', 'Default') + ': '; }
        function runSelect() { return select('run', form.run, [['temp', 'lg-run-temp'], ['service', 'lg-run-service'], ['docker', 'lg-run-docker']]); }
        function osSelect() { return select('os', form.os, [['linux', '', 'Linux'], ['macos', '', 'macOS'], ['cmd', '', 'Windows cmd'], ['powershell', '', 'PowerShell']]); }

        // focusKey names the control that has the focus, so that the page drawn
        // again puts it back.
        function focusKey() {
            var a = document.activeElement;
            if (!a || a === document.body || !$root[0].contains(a)) return null;
            var sel = a.hasAttribute('data-bind') ? '[data-bind="' + a.getAttribute('data-bind') + '"]'
                : a.hasAttribute('data-act') ? '[data-act="' + a.getAttribute('data-act') + '"][data-i="' + a.getAttribute('data-i') + '"]' + (a.hasAttribute('data-j') ? '[data-j="' + a.getAttribute('data-j') + '"]' : '')
                : a.hasAttribute('data-copy') ? '[data-copy="' + a.getAttribute('data-copy') + '"]' : null;
            if (!sel) return null;
            var range = typeof a.selectionStart === 'number' && /^(text|search|url|tel|password)$/.test(a.type) ? [a.selectionStart, a.selectionEnd] : null;
            return {sel: sel, range: range};
        }
        function restoreFocus(key) {
            if (!key) return;
            var el;
            [].concat(key.sel).some(function (sel) { el = $root.find(sel).filter(':not(:disabled)')[0]; return el; });
            if (!el) return;
            el.focus({preventScroll: true});
            if (key.range && typeof el.setSelectionRange === 'function') { try { el.setSelectionRange(key.range[0], key.range[1]); } catch (e) { /* not a text control */ } }
        }
        function render(focus) {
            var kept = focus === undefined ? focusKey() : focus;
            var html = '<form class="form-horizontal resource-form" onsubmit="return false"><div class="lg-grid">'
                + field('lg-run', runSelect()) + field('lg-os', osSelect());
            if (form.run === 'docker') {
                html += textField('dockerImage', form.dockerImage, 'dockerImage', 'lg-docker-image', NPC_IMAGE);
            } else {
                html += field('lg-bin', select('bin', form.bin, [['dot', 'lg-bin-dot'], ['plain', 'lg-bin-plain'], ['custom', 'lg-bin-custom']]));
                if (form.bin === 'custom') html += textField('binPath', form.binPath, 'binPath', 'lg-bin-custom');
            }
            html += '</div>';
            html += '<h4 class="lg-title"><span langtag="lg-paths"></span></h4>' + form.paths.map(pathCard).join('')
                + '<button type="button" class="btn btn-outline btn-primary btn-sm" data-act="path-add"><i class="fa fa-plus" aria-hidden="true"></i> <span langtag="lg-add-path"></span></button>'
                + '<details class="lg-adv" data-adv="form" data-i="0"' + (open.get(form) ? ' open' : '') + '><summary><span langtag="lg-advanced"></span></summary><div class="lg-grid">'
                + field('lg-usage', select('pipes', form.pipes, [['single', 'lg-mode-single'], ['multi', 'lg-mode-multi']]))
                + field('lg-scheduler', select('scheduler', form.scheduler, SCHEDULERS.map(function (s) { return [s, s ? 'lg-sch-' + s : 'lg-default', s]; })))
                + '<div class="lg-field"><label><input type="checkbox" data-bind="named"' + (form.named ? ' checked' : '') + '> <span langtag="lg-named"></span></label>'
                + (form.named ? input('name', form.name, '') : '') + '</div>'
                + '</div></details>';
            html += '<h4 class="lg-title"><span langtag="lg-access"></span></h4>' + (ctx.visitorKey ? '<p class="small text-muted" langtag="lg-note-visitor"></p>' : '') + form.access.map(accessCard).join('')
                + '<button type="button" class="btn btn-outline btn-primary btn-sm" data-act="access-add"><i class="fa fa-plus" aria-hidden="true"></i> <span langtag="lg-add-access"></span></button>';
            if (form.access.length && !ctx.visitorKey) html += '<div class="lg-field"><label><input type="checkbox" data-bind="asClient"' + (form.asClient ? ' checked' : '') + '> <span langtag="lg-as-client"></span></label>' + hint('lg-hint-as-client') + '</div>';
            html += '<h4 class="lg-title"><span langtag="lg-output"></span></h4><div class="alert alert-danger lg-errs" role="alert" hidden><span langtag="lg-errs"></span></div>'
                + '<p class="text-warning small" langtag="lg-note-secret"></p><div id="lg-outputs"></div>';
            html += '<div class="lg-actions"><button type="button" class="btn btn-primary" data-act="save"><span langtag="lg-save"></span></button> '
                + '<button type="button" class="btn btn-outline btn-secondary" data-act="cancel"><span langtag="lg-cancel"></span></button> '
                + '<button type="button" class="btn btn-outline btn-secondary" data-act="restore"><span langtag="lg-restore"></span></button>'
                + '<span class="small text-muted lg-restore-hint" langtag="lg-restore-hint"></span></div></form>';
            $root.html(html);
            refresh();
            if ($.fn.setLang) $('body').setLang('#launch-root');
            restoreFocus(kept);
        }
        // The outputs are tabs: one shown at a time, the one-line command first.
        var OUTS = [['one', 'lg-oneline'], ['multi', 'lg-multiline'], ['jsonc', 'lg-jsonc'], ['base64', 'lg-base64']], shown = 'one';
        function outputTabs() {
            return '<div class="lg-output"><div class="lg-output-head"><div class="btn-group lg-tabs" role="tablist">' + OUTS.map(function (o) {
                return '<button type="button" role="tab" class="btn btn-sm ' + (o[0] === shown ? 'btn-primary' : 'btn-outline btn-secondary') + '" aria-selected="' + (o[0] === shown) + '" data-tab="' + o[0] + '"><span langtag="' + o[1] + '"></span></button>';
            }).join('') + '</div><button type="button" class="btn btn-primary btn-sm" data-copy="out"><i class="fa fa-copy" aria-hidden="true"></i> <span langtag="lg-copy"></span></button></div>'
                + '<pre id="lg-out" tabindex="0"></pre><div class="small text-muted" data-tabnote></div></div>';
        }
        // The bare launch link, and each access, ready to paste on their own.
        function linkRow(kind, i, label) {
            return '<div class="lg-link"><label class="small text-muted" for="lg-link-' + i + '"><span langtag="' + label + '"></span></label>'
                + '<div class="input-group input-group-sm"><input id="lg-link-' + i + '" class="form-control lg-link-value" readonly spellcheck="false" data-link="' + i + '">'
                + '<span class="input-group-btn"><button type="button" class="btn btn-primary" data-copy-link="' + i + '"><i class="fa fa-copy" aria-hidden="true"></i> <span langtag="lg-copy"></span></button></span></div></div>';
        }
        function linkBlock() {
            return '<div class="lg-links">' + linkRow('launch', 0, 'lg-launch-link') + '<div data-links-access></div></div>';
        }
        function refresh() {
            var out = outputs(form, ctx), errs = validate(form, ctx);
            var box = $root.find('#lg-outputs');
            if (!box.children().length) box.html(linkBlock() + outputTabs() + '<div class="text-muted small" data-note="service"></div>');
            $root.find('[data-link="0"]').val(out.link);
            var acc = $root.find('[data-links-access]');
            if (acc.children().length !== out.access.length) acc.html(out.access.map(function (_, i) { return linkRow('access', i + 1, 'lg-access-link'); }).join(''));
            out.access.forEach(function (v, i) { $root.find('[data-link="' + (i + 1) + '"]').val(v); });
            $root.find('[data-link]').toggleClass('lg-bad', errs.length > 0);
            $root.find('#lg-out').text(out[shown]).toggleClass('lg-bad', errs.length > 0);
            $root.find('[data-tabnote]').html(shown === 'jsonc' ? '<span langtag="lg-note-jsonc"></span>' : shown === 'base64' ? '<span langtag="lg-note-base64"></span>' : '');
            $root.find('.lg-errs').prop('hidden', !errs.length);
            $root.find('[data-err]').empty();
            errs.forEach(function (e) { $root.find('[data-err="' + e.at + '"]').append('<span langtag="' + e.id + '"></span> '); });
            form.access.forEach(function (a, i) {
                var msg = '', ip = listenIP(a), loop = ip === '127.0.0.1' || ip === '::1';
                var hasAuth = (a.auth || []).some(function (u) { return trim(u.user); });
                if (accountType(a.type) && !loop && !hasAuth) msg = '<span langtag="lg-warn-noauth"></span>';
                if (a.type === 'transparent') {
                    if (!loop) msg = '<span langtag="lg-warn-lan"></span><br>';
                    msg += '<span langtag="lg-note-transparent"></span><pre>iptables -t nat -A OUTPUT -p tcp -d 10.0.0.0/8 -j REDIRECT --to-ports ' + esc(trim(a.port)) + '</pre>';
                }
                $root.find('[data-note="' + i + '"]').html(msg);
            });
            $root.find('[data-note="service"]').html(form.run === 'service' ? '<span langtag="lg-note-service"></span>' : '');
            if ($.fn.setLang) $('body').setLang('#lg-outputs');
            if ($.fn.setLang) $('body').setLang('[data-err]');
            if ($.fn.setLang) $('body').setLang('[data-note]');
            if ($.fn.setLang) $('body').setLang('[data-tabnote]');
        }
        function setBind(path, value) {
            var keys = path.split('.'), o = form;
            for (var i = 0; i < keys.length - 1; i++) o = o[keys[i]];
            o[keys[keys.length - 1]] = value;
        }
        function afterType(i) {
            var a = form.access[i];
            if (proxyType(a.type)) a.target = '';
            if (!accountType(a.type)) a.auth = [];
        }
        var structural = /^(run|os|bin|named|paths\.\d+\.carrier|access\.\d+\.type|pipes|scheduler)$/;
        $root.on('input change', '[data-bind]', function (ev) {
            var bind = this.getAttribute('data-bind'), value = this.type === 'checkbox' ? this.checked : this.getAttribute('data-type') === 'bool' ? this.value === 'true' : this.value;
            setBind(bind, value);
            if (ev.type === 'change' && structural.test(bind)) {
                var m = /^access\.(\d+)\.type$/.exec(bind);
                if (m) afterType(+m[1]);
                var c = /^paths\.(\d+)\.carrier$/.exec(bind);
                if (bind === 'os' && form.os !== 'linux') form.access.forEach(function (a) { if (a.type === 'transparent') a.type = 'mixed'; });
                render();
                return;
            }
            refresh();
        });
        $root.on('change', '[data-multi-value]', function () {
            var group = $(this).closest('[data-multi]'), bind = group.attr('data-multi'), v = this.getAttribute('data-multi-value');
            var o = form;
            bind.split('.').forEach(function (k) { o = o[k]; });
            var cur = list(o), at = cur.indexOf(v);
            if (this.checked && at < 0) cur.push(v);
            else if (!this.checked && at >= 0) cur.splice(at, 1);
            setBind(bind, cur.join(','));
            group.find('.lg-order').text(cur.join(' → '));
            refresh();
        });
        // toggle does not bubble: it is caught on the way down. The state is kept
        // for the object of the card, so that drawing the page again leaves every
        // advanced part as the user left it.
        $root[0].addEventListener('toggle', function (ev) {
            var el = ev.target;
            if (!el.matches || !el.matches('details[data-adv]') || !el.isConnected) return;
            var kind = el.getAttribute('data-adv'), i = +el.getAttribute('data-i');
            var obj = kind === 'form' ? form : kind === 'path' ? form.paths[i] : form.access[i];
            if (obj) open.set(obj, el.open);
        }, true);
        function move(list, i, d) { var t = list[i]; list[i] = list[i + d]; list[i + d] = t; }
        function post(data, done) {
            $.post(ctx.base + '/' + ctx.save, data, function (res) {
                showMsg(langreply(res && res.msg), res && res.status ? 'success' : 'error', 2000);
                if (res && res.status && done) done();
            });
        }
        $root.on('click', '[data-act]', function () {
            var act = this.getAttribute('data-act'), i = +this.getAttribute('data-i'), j = +this.getAttribute('data-j');
            var focus;
            switch (act) {
                case 'path-add': form.paths.push(newPath(ctx._primary)); break;
                case 'path-del': if (form.paths.length > 1) form.paths.splice(i, 1); break;
                case 'path-up': move(form.paths, i, -1); focus = {sel: ['[data-act="path-up"][data-i="' + (i - 1) + '"]', '[data-act="path-down"][data-i="' + (i - 1) + '"]']}; break;
                case 'path-down': move(form.paths, i, 1); focus = {sel: ['[data-act="path-down"][data-i="' + (i + 1) + '"]', '[data-act="path-up"][data-i="' + (i + 1) + '"]']}; break;
                case 'access-add': form.access.push(newAccess(ctx)); break;
                case 'access-del': form.access.splice(i, 1); break;
                case 'access-up': move(form.access, i, -1); focus = {sel: ['[data-act="access-up"][data-i="' + (i - 1) + '"]', '[data-act="access-down"][data-i="' + (i - 1) + '"]']}; break;
                case 'access-down': move(form.access, i, 1); focus = {sel: ['[data-act="access-down"][data-i="' + (i + 1) + '"]', '[data-act="access-up"][data-i="' + (i + 1) + '"]']}; break;
                case 'auth-add': form.access[i].auth.push({user: '', pass: ''}); open.set(form.access[i], true); break;
                case 'auth-del': form.access[i].auth.splice(j, 1); break;
                case 'save': post({id: ctx.id, form: JSON.stringify(form)}); return;
                // restore only resets the form on the page; it takes effect when saved
                case 'restore': form = defaultForm(ctx); open = new WeakMap(); render(); return;
                case 'cancel': if (typeof ctx.cancel === 'function') ctx.cancel(); else window.history.back(); return;
            }
            render(focus);
        });
        $root.on('click', '[data-copy]', function () { copyText($('#lg-out').text()); });
        $root.on('click', '[data-copy-link]', function () { copyText($root.find('[data-link="' + this.getAttribute('data-copy-link') + '"]').val()); });
        $root.on('focus', '.lg-link-value', function () { this.select(); });
        $root.on('click', '[data-tab]', function () {
            shown = this.getAttribute('data-tab');
            $root.find('[data-tab]').each(function () {
                var on = this.getAttribute('data-tab') === shown;
                $(this).toggleClass('btn-primary', on).toggleClass('btn-outline btn-secondary', !on).attr('aria-selected', on);
            });
            refresh();
        });
        render();
    }

    root.LaunchGen = {defaultForm: defaultForm, normalize: normalize, outputs: outputs, validate: validate, detail: detail, fill: fill, mount: mount, serverDocker: serverDocker};
    if (typeof module !== 'undefined' && module.exports) module.exports = root.LaunchGen;
})(typeof window !== 'undefined' ? window : globalThis);
