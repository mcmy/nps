// The start command generator: the one place that turns a saved form and
// the current keys into npc commands, for its page and for list details.
(function (root) {
    'use strict';
    var CARRIERS = ['auto', 'tcp', 'tls', 'ws', 'wss', 'http', 'https', 'quic'];
    var SCHEDULERS = ['', 'affinity', 'session_affinity', 'spread_eta', 'spread_round_robin', 'spread_rate_weighted'];
    var PATH_FIELDS = {addr: '', port: '', path: '', alpn: '', sni: '', host: '', http: '', subprotocol: '', tier: '', weight: '', standby: false, count: '', dirs: '', kinds: ''};

    var DEFAULT_SUBPROTOCOL = 'binary';
    var NPC_IMAGE = 'ghcr.io/mcmy/nps-client';
    var NPS_IMAGE = 'ghcr.io/mcmy/nps-server';

    function trim(v) { return v == null ? '' : String(v).trim(); }
    function isWS(c) { return c === 'ws' || c === 'wss'; }
    function isHTTP(c) { return isWS(c) || c === 'http' || c === 'https'; }
    function usesALPN(c) { return c === 'tls' || c === 'quic'; }
    function accountType(t) { return t === 'mixed' || t === 'socks5' || t === 'http'; }
    function proxyType(t) { return accountType(t) || t === 'transparent'; }
    // list splits a comma list into its trimmed, non-empty items.
    function list(v) { return trim(v).split(',').map(trim).filter(Boolean); }
    // the values a field offers: what the profile of the connection accepts (lib/connprofile)
    var KINDS_HTTP = ['websocket', 'streaming', 'split', 'exchange'];
    function httpOptions(c) { return c === 'https' ? ['http/1.1', 'h2', 'h3'] : c === 'http' ? ['http/1.1'] : ['http/1.1', 'h2']; }
    function kindOptions(c) { return isWS(c) ? ['websocket'] : KINDS_HTTP; }
    function assign(a, b) { for (var k in b) if (Object.prototype.hasOwnProperty.call(b, k)) a[k] = b[k]; return a; }

    // enc percent-encodes a value, leaving what is safe and easier to read.
    function enc(v) {
        return encodeURIComponent(v).replace(/[!'()*]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); })
            .replace(/%2C/g, ',').replace(/%2F/g, '/').replace(/%3A/g, ':');
    }
    function encKey(v) { return encodeURIComponent(v).replace(/[!'()*]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); }); }

    // carriers reads the server's launch links into {carrier: {host, port, path, alpn}}.
    function carriers(map) {
        var out = {};
        Object.keys(map || {}).forEach(function (typ) {
            var m = /^npc:\/\/@(\[[^\]]+\]|[^:/?]+):(\d+)([^?]*)(?:\?(.*))?$/.exec(map[typ] || '');
            if (!m) return;
            var a = /(?:^|&)alpn=([^&]*)/.exec(m[4] || ''), k = /(?:^|&)admit_key=([^&]*)/.exec(m[4] || '');
            out[typ] = {host: m[1].replace(/^\[|\]$/g, ''), port: m[2], path: decodeURI(m[3] || ''), alpn: a ? decodeURIComponent(a[1]) : '', admitKey: k ? decodeURIComponent(k[1]) : ''};
        });
        return out;
    }

    function prepare(ctx) {
        if (ctx._def) return ctx;
        ctx._def = carriers(ctx.carriers);
        var m = /type=([a-z]+)/.exec(ctx.primary || '');
        ctx._primary = m && ctx._def[m[1]] ? m[1] : (CARRIERS.filter(function (c) { return ctx._def[c]; })[0] || 'tcp');
        ctx._windows = /\.exe$/.test(ctx.bin || '');
        return ctx;
    }

    function newPath(carrier) { return assign({carrier: carrier}, PATH_FIELDS); }
    function newAccess(ctx) { return {type: 'tcp', ip: '', port: '2000', target: '', mode: 'auto', local_proxy: false, key: '', auth: []}; }
    // serverDials is whether access a asks nps to reach the target: only
    // where the tunnel lets it (always offered for an access by key).
    function serverDials(a, ctx) { return !!a.local_proxy && (ctx.kind !== 'tunnel' || !!ctx.localProxy); }

    function defaultForm(ctx) {
        prepare(ctx);
        return {run: 'temp', os: ctx._windows ? 'powershell' : 'linux', bin: 'plain', binPath: '', dockerImage: '', named: false, name: '', asClient: false, pipes: 'single', scheduler: '',
            paths: [newPath(ctx._primary)], access: ctx.kind === 'tunnel' ? [newAccess(ctx)] : []};
    }

    // normalize makes a saved form complete; it may come from another version.
    function normalize(saved, ctx) {
        var form = defaultForm(ctx), s = saved;
        if (typeof s === 'string') { try { s = s ? JSON.parse(s) : null; } catch (e) { s = null; } }
        if (!s || typeof s !== 'object') return form;
        ['run', 'os', 'bin', 'binPath', 'dockerImage', 'pipes', 'scheduler', 'name'].forEach(function (k) { if (typeof s[k] === 'string') form[k] = s[k]; });
        form.named = !!s.named;
        form.asClient = !!s.asClient;
        if (Array.isArray(s.paths) && s.paths.length) form.paths = s.paths.map(function (p) {
            var o = assign(newPath(CARRIERS.indexOf(p.carrier) >= 0 ? p.carrier : ctx._primary), p);
            // bidi alone is what no dirs means
            if (trim(o.dirs) === 'bidi') o.dirs = '';
            return o;
        });
        if (Array.isArray(s.access)) form.access = s.access.map(function (a) { var o = assign(newAccess(ctx), a); o.auth = Array.isArray(a.auth) ? a.auth : []; return o; });
        return form;
    }

    function effective(p, ctx) {
        var d = ctx._def[p.carrier] || {};
        var usesDefault = !trim(p.addr);
        var path = isHTTP(p.carrier) || p.carrier === 'auto' ? (trim(p.path) || d.path || '') : '';
        if (path && path.charAt(0) !== '/') path = '/' + path;
        // On the bridge path the server shares with old npc, the core protocol is
        // told by the subprotocol; a custom address or path may be another path
        // (new_protocol_ws_paths), so nothing is added there.
        var shared = !trim(p.addr) && !trim(p.port) && !trim(p.path);
        var sub = shared && (isHTTP(p.carrier) || (p.carrier === 'auto' && path)) ? DEFAULT_SUBPROTOCOL : '';
        return {carrier: p.carrier, subprotocol: sub, host: trim(p.addr) || d.host || '', port: trim(p.port) || d.port || '', path: path,
            alpn: usesALPN(p.carrier) ? (trim(p.alpn) || (usesDefault ? d.alpn || '' : '')) : '',
            admitKey: d.admitKey || ''};
    }
    function hostPort(e) { return (e.host.indexOf(':') >= 0 ? '[' + e.host + ']' : e.host) + ':' + e.port; }

    function pathParams(p, e, multi) {
        var q = [];
        function add(k, v) { if (trim(v) !== '') q.push([k, trim(v)]); }
        add('host', p.host); add('sni', p.sni); add('alpn', e.alpn);
        if (isHTTP(p.carrier)) { add('http', p.http); add('subprotocol', trim(p.subprotocol) || e.subprotocol); add('kinds', p.kinds); }
        else if (p.carrier === 'auto') add('subprotocol', e.subprotocol);
        if (isHTTP(p.carrier) || p.carrier === 'auto') add('admit_key', e.admitKey);
        if (multi) add('tier', p.tier);
        add('weight', p.weight); if (p.standby) q.push(['standby', 'true']);
        add('count', p.count); add('dirs', p.dirs);
        return q;
    }

    function linkOf(form, ctx) {
        var multi = form.paths.length > 1;
        var first = form.paths[0], fe = effective(first, ctx);
        var q = [['type', first.carrier]].concat(pathParams(first, fe, multi));
        var s = q.map(function (kv) { return kv[0] + '=' + enc(kv[1]); }).join('&');
        if (form.pipes === 'multi') s += '&pipes=multi';
        if (trim(form.scheduler)) s += '&scheduler_up=' + enc(form.scheduler);
        if (asClientOf(form, ctx)) s += '&role=client,visitor';
        form.paths.slice(1).forEach(function (p) {
            var e = effective(p, ctx);
            var inner = pathParams(p, e, multi).map(function (kv) { return kv[0] + '=' + enc(kv[1]); }).join(';');
            // the alt value is decoded once as a parameter of the link
            s += '&alt=' + (p.carrier + '://' + hostPort(e) + e.path + (inner ? '?' + inner : '')).replace(/%/g, '%25');
        });
        var label = connName(form);
        return 'npc://' + encKey(ctx.vkey || '') + '@' + hostPort(fe) + fe.path + '?' + s + (label ? '#' + encKey(label) : '');
    }

    function connName(form) { return form.named ? trim(form.name) : ''; }
    // asClientOf: the connection also joins as an ordinary client. A visitor
    // key cannot, and without local accesses it is one anyway.
    function asClientOf(form, ctx) { return !!form.asClient && !ctx.visitorKey && form.access.length > 0; }
    function accessKey(a, ctx) { return ctx.kind === 'tunnel' ? ctx.password || '' : trim(a.key); }
    // listenIP is where a local access listens: loopback unless the form names
    // another address, so a generated access is not open to the network by default.
    function listenIP(a) { return trim(a.ip) || '127.0.0.1'; }
    function accessArg(a, ctx, via) {
        var ip = listenIP(a);
        var s = a.type + '://' + (ip.indexOf(':') >= 0 ? '[' + ip + ']' : ip) + ':' + trim(a.port) + '?access=' + encKey(accessKey(a, ctx));
        if (trim(a.target) && !proxyType(a.type)) s += '&target=' + enc(trim(a.target));
        if (a.mode && a.mode !== 'auto') s += '&conn_mode=' + a.mode;
        if (serverDials(a, ctx)) s += '&local_proxy=true';
        if (accountType(a.type)) (a.auth || []).forEach(function (u) { if (trim(u.user)) s += '&auth=' + enc(trim(u.user)) + ':' + enc(u.pass || ''); });
        if (via) s += '&via=' + enc(via);
        return s;
    }

    function shellOf(form) { return form.os === 'cmd' ? 'cmd' : form.os === 'powershell' ? 'powershell' : 'bash'; }
    function quote(v, shell) {
        if (shell === 'bash') {
            if (/[$`"\\!]/.test(v)) return "'" + v.replace(/'/g, "'\\''") + "'";
            return '"' + v + '"';
        }
        if (shell === 'cmd') return '"' + v.replace(/"/g, '\\"') + '"';
        if (/[$`"]/.test(v)) return "'" + v.replace(/'/g, "''") + "'";
        return '"' + v + '"';
    }
    function programOf(form, shell) {
        var bin = form.bin === 'plain' ? 'npc' : './npc', windows = shell !== 'bash';
        if (form.bin === 'custom' && trim(form.binPath)) bin = trim(form.binPath);
        if (windows) {
            if (form.bin === 'dot') bin = '.\\npc.exe';
            else if (!/\.exe$/i.test(bin)) bin += '.exe';
        }
        if (!/[\s&()^;'"$`]/.test(bin)) return bin;
        return (shell === 'powershell' ? '& ' : '') + quote(bin, shell);
    }
    // An image is a single command argument. Exclude shell metacharacters
    // while accepting registry ports, tags and content digests.
    function validImage(image) {
        return /^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/.test(image);
    }

    function serverDocker(customImage) {
        var image = trim(customImage) || NPS_IMAGE;
        return validImage(image) ? 'docker run -d --restart=always --name nps --net=host -v "$PWD/conf:/conf" ' + image : '';
    }

    function headOf(form, shell) {
        if (form.run === 'docker') {
            var image = trim(form.dockerImage);
            return ['docker', 'run', '-d', '--restart=always', '--name', 'npc', '--net=host', validImage(image) ? image : NPC_IMAGE];
        }
        return form.run === 'service' ? [programOf(form, shell), 'install'] : [programOf(form, shell)];
    }
    var CONT = {bash: ' \\', cmd: ' ^', powershell: ' `'};

    function document_(form, ctx) {
        var multi = form.paths.length > 1;
        var doc = {vkey: ctx.vkey || '', paths: form.paths.map(function (p) {
            var e = effective(p, ctx), o = {url: e.carrier + '://' + hostPort(e) + e.path};
            // the schema has no admit_key field: it rides in the query of url
            pathParams(p, e, multi).forEach(function (kv) {
                if (kv[0] === 'admit_key') { o.url += '?admit_key=' + enc(kv[1]); return; }
                var n = Number(kv[1]);
                o[kv[0]] = ['tier', 'weight', 'count'].indexOf(kv[0]) >= 0 ? n : kv[0] === 'standby' ? true : kv[1];
            });
            return o;
        })};
        var session = {};
        if (form.pipes === 'multi') session.max_pipes = 2;
        if (trim(form.scheduler)) session.scheduler_up = trim(form.scheduler);
        if (Object.keys(session).length) doc.session = session;
        if (asClientOf(form, ctx)) doc.role = 'client,visitor';
        if (form.access.length) doc.access = form.access.map(function (a) {
            var o = {access: accessKey(a, ctx), local_type: a.type, local_port: Number(a.port) || 0};
            o.local_ip = listenIP(a);
            if (trim(a.target) && !proxyType(a.type)) o.target = trim(a.target);
            if (a.mode && a.mode !== 'auto') o.conn_mode = a.mode;
            if (serverDials(a, ctx)) o.local_proxy = true;
            if (accountType(a.type)) {
                var auth = (a.auth || []).filter(function (u) { return trim(u.user); }).map(function (u) { return {user: trim(u.user), pass: u.pass || ''}; });
                if (auth.length) o.auth = auth;
            }
            return o;
        });
        // a named connection is a profile: its key is the name -L's via refers to
        if (connName(form)) { var named = {}; named[connName(form)] = doc; return {profiles: named}; }
        return doc;
    }

    function base64(text) {
        var b = typeof Buffer !== 'undefined' ? Buffer.from(text, 'utf8').toString('base64') : btoa(unescape(encodeURIComponent(text)));
        return b.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    // outputs is everything the generator prints for form and the current keys.
    function outputs(form, ctx) {
        prepare(ctx);
        var shell = shellOf(form), head = headOf(form, shell);
        var args = ['-launch=' + quote(linkOf(form, ctx), shell)].concat(form.access.map(function (a) { return '-L=' + quote(accessArg(a, ctx, connName(form)), shell); }));
        var doc = document_(form, ctx);
        return {
            // link and access are the bare values, for a form such as LuCI
            // that takes them one per field.
            link: linkOf(form, ctx),
            access: form.access.map(function (a) { return accessArg(a, ctx, connName(form)); }),
            one: head.concat(args).join(' '),
            multi: head.join(' ') + CONT[shell] + '\n  ' + args.join(CONT[shell] + '\n  '),
            jsonc: '// npc -launch=@npc.jsonc\n// contains keys in clear text\n' + JSON.stringify(doc, null, 2),
            base64: head.concat(['-launch=' + base64(JSON.stringify(doc))]).join(' ')
        };
    }

    // validate returns [{at, id}]: id is a language string, at the field.
    function validate(form, ctx) {
        prepare(ctx);
        var errs = [];
        var image = trim(form.dockerImage);
        if (form.run === 'docker' && image && !validImage(image)) errs.push({at: 'dockerImage', id: 'lg-err-image'});
        function port(v, at) { if (trim(v) !== '' && !(/^\d+$/.test(trim(v)) && +v >= 1 && +v <= 65535)) errs.push({at: at, id: 'lg-err-port'}); }
        function int(v, at, min, id) { if (trim(v) !== '' && !(/^-?\d+$/.test(trim(v)) && +v >= min)) errs.push({at: at, id: id}); }
        form.paths.forEach(function (p, i) {
            var e = effective(p, ctx), at = 'p' + i + '.';
            if (!e.host || !e.port) errs.push({at: at + 'addr', id: 'lg-err-addr'});
            // Only a host name or IP: a path or port typed here would end up
            // inside the host of the link.
            else if (/[\/?#@\s]/.test(e.host) || (e.host.indexOf(':') >= 0 && !/^[0-9a-fA-F:.]+(%[\w.-]+)?$/.test(e.host))) errs.push({at: at + 'addr', id: 'lg-err-host'});
            port(p.port, at + 'port');
            int(p.tier, at + 'tier', -1e9, 'lg-err-number');
            int(p.weight, at + 'weight', 0, 'lg-err-number');
            int(p.count, at + 'count', 1, 'lg-err-count');
            if (isHTTP(p.carrier) && list(p.http).some(function (h) { return httpOptions(p.carrier).indexOf(h) < 0; })) errs.push({at: at + 'http', id: 'lg-err-http'});
            if (isHTTP(p.carrier) && list(p.kinds).some(function (k) { return kindOptions(p.carrier).indexOf(k) < 0; })) errs.push({at: at + 'kinds', id: 'lg-err-kinds'});
            var dirs = trim(p.dirs);
            if (dirs && dirs.split(',').some(function (d) { return ['bidi', 'up', 'down'].indexOf(trim(d)) < 0; })) errs.push({at: at + 'dirs', id: 'lg-err-dirs'});
        });
        var seen = {};
        form.access.forEach(function (a, i) {
            var at = 'a' + i + '.';
            if (!trim(a.port)) errs.push({at: at + 'port', id: 'lg-err-port'}); else port(a.port, at + 'port');
            if (ctx.noRelay && a.mode === 'relay') errs.push({at: at + 'mode', id: 'lg-err-norelay'});
            if (ctx.kind !== 'tunnel' && !trim(a.key)) errs.push({at: at + 'key', id: 'lg-err-key'});
            if (ctx.kind === 'tunnel' && !ctx.defaultTarget && !proxyType(a.type) && !trim(a.target)) errs.push({at: at + 'target', id: 'lg-err-target'});
            (a.auth || []).forEach(function (u, j) { if (!trim(u.user) || trim(u.user).indexOf(':') >= 0) errs.push({at: at + 'auth' + j, id: 'lg-err-user'}); });
            var net = a.type === 'udp' ? ['udp'] : a.type === 'tcp_udp' ? ['tcp', 'udp'] : ['tcp'];
            net.forEach(function (n) {
                var key = n + trim(a.port);
                if (seen[key] && trim(a.port)) errs.push({at: at + 'port', id: 'lg-err-dup-port'});
                seen[key] = true;
            });
        });
        return errs;
    }

    root.NPSLaunch = { defaultForm, normalize, outputs, validate, serverDocker, NPC_IMAGE, DEFAULT_SUBPROTOCOL, CARRIERS, SCHEDULERS, list, trim, isWS, isHTTP, usesALPN, accountType, proxyType, httpOptions, kindOptions, prepare, newPath, newAccess, effective, listenIP, serverDials, programOf };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.NPSLaunch;
})(typeof window !== 'undefined' ? window : globalThis);
