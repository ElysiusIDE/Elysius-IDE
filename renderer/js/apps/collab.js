// Live Session: host / join a real-time collaboration session, participants, shared files, chat.
import { h, esc, time, copy, basename } from '../core/dom.js';
import { call, bus } from '../core/api.js';
import * as live from '../core/collab.js';
import { wm } from '../core/wm.js';
import { toast, fail, confirm } from '../core/ui.js';

export default {
  id: 'collab', title: 'Live Session', icon: 'collab', desc: 'Real-time collaborative editing', size: [460, 620], min: [340, 360], singleton: true,
  async create(win) {
    const saved = (await call('store:get', 'collab', {}).catch(() => ({}))) || {};
    const info = await call('app:info').catch(() => ({ user: '' }));
    const root = h('div.live-root.fill.scroll');
    win.body.appendChild(root);
    let busy = false;

    const remember = (patch) => { Object.assign(saved, patch); call('store:set', 'collab', saved).catch(() => {}); };
    const field = (label, inp) => h('label.live-field', h('span', label), inp);
    const KIND = { lan: 'same network', vpn: 'VPN (Tailscale/ZeroTier)', public: 'public', virtual: 'virtual adapter' };

    // Windows Firewall: shows whether other computers can reach this one, with a one-click fix.
    let fw = null;
    function firewallBox() {
      const box = h('div.live-fw');
      const draw = () => {
        box.innerHTML = '';
        if (!fw || !fw.supported) return;
        if (fw.allowed) { box.appendChild(h('div.c-acc.live-help', 'Firewall: allowed')); return; }
        const btn = h('button.btn.primary', { on: { click: async () => {
          btn.disabled = true; btn.textContent = 'Waiting for Windows…';
          try { fw = await call('collab:allowFirewall'); toast('Elysius IDE is now allowed through Windows Firewall', 'info', 'Firewall'); } catch (e) { fail(e, 'Firewall'); }
          draw();
        } } }, 'Allow in firewall');
        box.append(h('div.c-dim.live-help', { text: 'Windows Firewall blocks direct connections to this computer.' }), h('div.live-row', h('span.sp'), btn));
      };
      if (fw) draw(); else call('collab:firewall').then((r) => { fw = r; draw(); }).catch(() => {});
      return box;
    }
    const extractAddrs = (t) => [
      ...[...String(t).matchAll(/\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net)(?::(\d+))?/gi)].map((m) => m[1] + ':' + (m[2] || 443)),
      ...[...String(t).matchAll(/\b(\d{1,3}(?:\.\d{1,3}){3})(?::(\d+))?\b/g)].filter((m) => !/^(169\.254|127)\./.test(m[1])).map((m) => m[1] + (m[2] ? ':' + m[2] : ''))
    ];
    // The built-in Tailscale of the host: what it is doing and what (if anything) the host must do.
    function funnelBox(f) {
      if (!f || f.state === 'off') return null;
      const open = (url) => call('app:openExternal', url).catch(fail);
      if (f.state === 'ready') return h('div.c-acc.live-help.live-net', 'Ready. Anyone with the invite can join. ', h('span.c-mute', `(${f.name})`));
      const step = (text, label) => h('div.live-net-box', h('div.c-amber.live-help.live-net', text), f.url ? h('div.live-row', h('button.btn.primary', { on: { click: () => open(f.url) } }, label)) : null);
      if (f.state === 'auth') return step('Sign in to Tailscale in your browser. The rest happens by itself.', 'Open sign-in page');
      if (f.state === 'enable') return step('Last step, only the first time: press Enable on the Tailscale page in your browser.', 'Open that page');
      if (f.state === 'funnelError') return step(f.message || 'Tailscale could not open public access. Trying again.', 'Open Tailscale');
      if (f.state === 'unavailable') return h('div.c-dim.live-help.live-net', 'The built-in Tailscale helper is not in this build (npm run build:tsnet).');
      if (f.state === 'failed') return h('div.c-amber.live-help.live-net', `Built-in Tailscale: ${f.message || 'failed'}`);
      return h('div.c-dim.live-help.live-net', '◌ Starting the built-in Tailscale…', f.message ? ' ' + f.message : '');
    }

    function renderIdle() {
      root.innerHTML = '';
      const name = h('input.inp', { value: saved.name || info.user || '', placeholder: 'your display name', spellcheck: false });
      const port = h('input.inp', { value: saved.port || '7457', spellcheck: false, style: { width: '90px' } });
      const addr = h('input.inp', { value: saved.address || '', placeholder: 'elysius-pc.tailnet.ts.net', spellcheck: false });
      const code = h('input.inp.live-code-in', { placeholder: 'XXXX-XXXX-XXXX-XXXX', spellcheck: false });
      const hostBtn = h('button.btn.primary', { on: { click: async () => {
        if (busy) return; busy = true; hostBtn.disabled = true;
        remember({ name: name.value.trim(), port: port.value.trim() });
        try { await live.host({ name: name.value.trim(), port: Number(port.value) || 7457 }); } catch (e) { fail(e, 'Host'); }
        busy = false; hostBtn.disabled = false;
      } } }, 'Start session');
      const joinBtn = h('button.btn.primary', { on: { click: async () => {
        if (busy) return;
        if (!/^[A-Z2-9]{16}$/i.test(code.value.replace(/[^A-Z0-9]/gi, ''))) { toast('Type the 16-character session code the host sent you (XXXX-XXXX-XXXX-XXXX)', 'warn', 'Join'); code.focus(); return; }
        busy = true; joinBtn.disabled = true; joinBtn.textContent = 'Connecting…';
        remember({ name: name.value.trim(), address: addr.value.trim() });
        try { await live.join({ address: addr.value.trim(), code: code.value.trim(), name: name.value.trim() }); } catch (e) { fail(e, 'Join'); }
        busy = false; joinBtn.disabled = false; joinBtn.textContent = 'Join';
      } } }, 'Join');
      for (const el of [code, addr]) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') joinBtn.click(); });
      // Accept a pasted invite ("… 192.168.1.20:7457 or 100.x.y.z:7457 … ABCD-EFGH-…") in either box and
      // split it into both fields. Every address is kept: JOIN tries them all and uses whichever answers.
      const onPaste = (e) => {
        const t = (e.clipboardData || {}).getData ? e.clipboardData.getData('text') : '';
        const c = /[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}/i.exec(t); const a = extractAddrs(t);
        // The code alone is enough (found over the internet); same-network addresses are a bonus.
        if (c) { e.preventDefault(); code.value = c[0].toUpperCase(); addr.value = a.join(', '); toast('Invite pasted. Click Join.', 'info', 'Live', 1800); }
      };
      code.addEventListener('paste', onPaste); addr.addEventListener('paste', onPaste);
      // LAN discovery
      const found = h('div.live-found');
      const findBtn = h('button.btn', { title: 'Look for Elysius IDE sessions on this network', on: { click: async () => {
        findBtn.disabled = true; findBtn.textContent = 'Searching…'; found.innerHTML = '';
        try {
          const list = await call('collab:discover', { ms: 1600 });
          if (!list.length) found.appendChild(h('div.c-amber.live-help', 'No sessions answered on this network. That\'s fine: joining with just the code works over the internet.'));
          for (const x of list) {
            const it = h('button.live-found-it', { on: { click: () => {
              addr.value = `${x.address}:${x.port}`;
              [...found.children].forEach((c) => c.classList.remove('on')); it.classList.add('on');
              code.focus(); toast(`selected ${x.name}'s session: now type the session code`, 'info', 'Live', 2500);
            } } }, h('b', x.name), h('span.c-dim', `${x.host ? x.host + ' · ' : ''}${x.address}:${x.port} · ${x.peers} in session${x.local ? ' · this computer' : ''}`));
            found.appendChild(it);
          }
        } catch (e) { fail(e, 'Find'); }
        findBtn.disabled = false; findBtn.textContent = 'Find on network';
      } } }, 'Find on network');
      root.append(
        h('div.live-intro', { html: 'Edit files together with cursors and chat. The host starts a session and sends the invite.' }),
        field('Your name', name),
        h('div.live-card',
          h('div.hdr', 'Host'),
          h('div.c-dim.live-help', 'Start a session and send the invite.'),
          h('div.live-row', h('span.sp'), hostBtn),
          h('details.live-adv', h('summary', 'Same-network options'),
            h('div.c-dim.live-help', 'Port for people on your network.'),
            h('div.live-row', field('Port', port)),
            firewallBox())),
        h('div.live-card',
          h('div.hdr', 'Join'),
          h('div.c-dim.live-help', 'Paste the whole invite into either box.'),
          field('Code', code), field('Link from the host', addr), h('div.live-row', h('span.sp'), joinBtn),
          h('details.live-adv', h('summary', 'Host on the same network?'),
            h('div.live-row', h('span.sp'), findBtn), found))
      );
      win.setSub('offline'); win.setBadge('');
    }

    function renderLive() {
      const s = live.session;
      root.innerHTML = '';
      // header
      const head = h('div.live-card.live-head');
      if (s.role === 'host') {
        const reachable = s.addresses.filter((a) => a.kind !== 'virtual');
        const lan = s.port ? (reachable.length ? reachable : s.addresses).map((a) => `${a.address}:${s.port}`).join(', ') : '';
        const tsAddr = () => (s.tailscale && s.tailscale.running && s.port ? `${s.tailscale.ip}:${s.port}` : '');
        const funnelAddr = () => (s.funnel && s.funnel.state === 'ready' ? `${s.funnel.name}:${s.funnel.port}` : '');
        const inviteText = () => `Join my Elysius IDE live session: open Elysius IDE → Live Session, paste this and click Join.\ncode: ${s.code}${funnelAddr() ? `\n(link: ${funnelAddr()})` : ''}${tsAddr() ? `\n(Tailscale: ${tsAddr()})` : ''}${lan ? `\n(same network: ${lan})` : ''}`;
        // Reachable from anywhere over Tailscale and/or direct peer-to-peer.
        const t = s.tailscale;
        const tsReady = !!(t && t.running && s.port);
        const net = h('div.live-net-box',
          funnelBox(s.funnel),
          tsReady
            ? h('div.c-acc.live-help.live-net', 'Tailscale connected. ', h('span.c-mute', `(${t.name || t.ip} · ${t.ip}:${s.port})`))
            : t && t.installed ? h('div.c-dim.live-help.live-net', `Installed Tailscale: ${!s.port ? 'the direct port is busy.' : (t.reason || 'status unknown.')}`) : null,
          {
            connecting: h('div.c-dim.live-help.live-net', 'Setting up a direct connection…'),
            online: h('div.c-acc.live-help.live-net', 'Direct connection ready.'),
            error: h('div.c-dim.live-help.live-net', `Direct internet connection not available. ${s.p2pError || ''}`),
            off: null
          }[s.p2p] || null);
        head.append(
          h('div.hdr', 'Hosting', h('span.sp'), h('span.pill.c-acc', '● live')),
          h('div.live-code', { title: 'click to copy the invite', on: { click: () => { copy(inviteText()); toast('invite copied'); } } }, s.code),
          funnelAddr() ? h('div.live-row', h('span.c-dim', 'Link'), h('span.live-addr', { title: 'click to copy', on: { click: () => { copy(funnelAddr()); toast('link copied'); } } }, funnelAddr())) : null,
          h('div.c-dim.live-help', funnelAddr() ? 'Send the invite. It holds the code and the link.' : 'Wait for the link to appear before sending the invite to someone on another network.'),
          net,
          h('div.live-row', h('button.btn.primary', { on: { click: () => { copy(inviteText()); toast('invite copied: send it to your collaborator'); } } }, 'Copy invite'), h('span.sp'), h('button.btn.danger', { on: { click: async () => { if (await confirm('End session', 'End the live session for everyone?', { danger: true, ok: 'End session' })) live.leave(); } } }, 'End session')),
          h('details.live-adv', h('summary', 'Same-network details'),
            s.port ? h('div.live-addrs', s.addresses.length ? s.addresses.map((a, i) => h('span.live-addr' + (a.kind === 'virtual' ? '.virt' : ''), { title: `${a.iface} · click to copy`, on: { click: () => { copy(`${a.address}:${s.port}`); toast('address copied'); } } }, `${a.address}:${s.port}`, h('small', ` ${i === 0 ? 'best · ' : ''}${KIND[a.kind] || a.kind}`))) : h('span.c-amber', 'no network connection found')) : h('div.c-amber.live-help', 'The direct port was busy, so only internet joining is active.'),
            h('div.c-mute.live-help', 'People on your network can use these addresses.'),
            firewallBox())
        );
      } else {
        head.append(
          h('div.hdr', 'Connected', h('span.sp'), h('span.pill.c-acc', '● live')),
          h('div', { html: `${esc(s.hostName)}'s session <span class="c-dim">${/internet/.test(s.host || '') ? '· peer-to-peer over the internet' : /Tailscale/.test(s.host || '') ? 'over ' + esc(s.host) : 'at ' + esc(s.host)}</span>` }),
          h('div.live-row', h('span.sp'), h('button.btn.danger', { on: { click: () => live.leave() } }, 'Leave'))
        );
      }
      // people
      const people = h('div.live-card', h('div.hdr', `PEOPLE (${s.peers.length})`),
        ...s.peers.map((p) => h('div.live-peer', { html: `<i class="live-dot c${p.color}"></i><b>${esc(p.name)}</b>${p.id === (s.me && s.me.id) ? ' <span class="c-dim">(you)</span>' : ''}${p.host ? ' <span class="pill c-dim">host</span>' : ''}` })));
      // files
      const files = h('div.live-card', h('div.hdr', `SHARED FILES (${s.docs.length})`, h('span.sp'), h('button.btn.primary', { on: { click: shareCurrent } }, 'Share current file')));
      if (!s.docs.length) files.appendChild(h('div.c-mute.live-help', 'Nothing shared yet.'));
      for (const d of s.docs) {
        const mine = d.owner === (s.me && s.me.id);
        const row = h('div.live-file', { html: `<span class="nm">${esc(d.name)}</span><span class="c-dim">${mine ? 'yours' : esc(d.ownerName)}</span>` });
        row.appendChild(h('button.btn', { on: { click: () => openShared(d) } }, 'Open'));
        if (mine) row.appendChild(h('button.btn.ghost', { title: 'Stop sharing', on: { click: () => live.unshare(d.id) } }, '×'));
        files.appendChild(row);
      }
      // chat
      const log = h('div.live-chat-log.sel-text');
      for (const m of s.chat) log.appendChild(chatLine(m));
      const inp = h('input.inp', { placeholder: 'message…  (Enter to send)', spellcheck: true });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && inp.value.trim()) { live.sendChat(inp.value); inp.value = ''; } });
      const chat = h('div.live-card.live-chat', h('div.hdr', 'Chat'), log, inp);
      root.append(head, people, files, chat);
      log.scrollTop = log.scrollHeight;
      s.unread = 0;
      win.setSub(s.role === 'host' ? `hosting · ${s.peers.length} in session` : `with ${s.hostName}`);
      win.setBadge('');
    }
    function chatLine(m) {
      const p = live.peerById(m.peer);
      return h('div.live-msg', { html: `<span class="c-mute">${time(m.ts).slice(0, 5)}</span> <b class="live-fg c${p ? p.color : 0}">${esc(m.name)}</b> ${esc(m.text)}` });
    }

    async function shareCurrent() {
      const ed = wm.recent('editor');
      const f = ed && ed.instance && ed.instance.activeFile && ed.instance.activeFile();
      if (!f) { toast('open a file in an editor first', 'warn'); return; }
      try { await live.share(f); } catch (e) { fail(e, 'Share'); }
    }
    function openShared(d) {
      // Owners edit their real file; everyone else gets a live virtual copy.
      bus.emit('open-file', live.pathOf(d.id) || live.virtualPath(d.id, d.name), {});
    }

    const render = () => (live.session.role ? renderLive() : renderIdle());
    const offs = [
      bus.on('collab:changed', render),
      bus.on('collab:chat', (m) => {
        if (!win.visible || !win.focused) { win.setBadge(String(live.session.unread)); if (!win.visible) toast(`${m.name}: ${m.text}`, 'info', 'Chat', 4000); }
      })
    ];
    render();
    return { onFocus: () => { live.session.unread = 0; win.setBadge(''); }, destroy: () => offs.forEach((f) => f()) };
  }
};
export { basename };
