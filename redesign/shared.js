/* Shared sample data + helpers for the six feed directions. */
(function () {
  const I = {
    heart: '<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z"/>',
    bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>',
    comment: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    plus: '<path d="M5 12h14M12 5v14"/>',
    home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    term: '<path d="m4 17 6-6-6-6M12 19h8"/>',
    trophy: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
    mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
    play: '<path d="M6 3l14 9-14 9z"/>',
    prev: '<path d="M19 20 9 12l10-8zM5 19V5"/>',
    next: '<path d="M5 4l10 8-10 8zM19 5v14"/>',
    music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  };

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const isAr = (s) => /[؀-ۿ]/.test(s || '');
  const icon = (n, s = 16) =>
    `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[n]}</svg>`;

  // t = relative age, a = short age, h = clock time
  const posts = [
    { u: 'penguin', t: '14 days ago', a: '14d', h: '2:12 PM', title: 'Hello World!', body: 'how are you vfwd' },
    { u: 'lostinsilence', t: '27 days ago', a: '27d', h: '5:19 AM', body: 'مساء الخير يا أهل المدينة' },
    { u: 'dovakin', admin: 1, t: '3 months ago', a: '3mo', h: '11:55 AM', body: 'حسبي الله ونعم الوكيل ولا حول ولا قوة إلا بالله', likes: 1 },
    { u: 'dovakin', admin: 1, t: '3 months ago', a: '3mo', h: '1:23 AM', big: 1, body: 'واعيًا ولا تتقيأ.\n\nإذا كان هناك تشوش أو إغماء، تشنج، صعوبة في الكلام أو الحركة، ضيق نفس/ألم بالصدر، أو حرارة جسم تقارب 40°م أو أكثر فهذه حالة طارئة وتحتاج إسعافًا فورًا.' },
    { u: 'dovakin', admin: 1, t: '3 months ago', a: '3mo', h: '1:21 AM', img: 'star', alt: 'to be a star you must burn' },
    { u: 'dovakin', admin: 1, t: '3 months ago', a: '3mo', h: '1:03 AM', img: 'eye', alt: 'an eye on a camcorder screen' },
    { u: 'dovakin', admin: 1, t: '3 months ago', a: '3mo', h: '9:55 PM', img: 'lion', alt: 'the lion is struggling' },
    { u: 'dovakin', admin: 1, t: '3 months ago', a: '3mo', h: '8:47 PM', img: 'room', alt: 'sketch of a man kneeling in a room' },
    { u: 'dovakin', admin: 1, t: '3 months ago', a: '3mo', h: '8:44 PM', img: 'dream', alt: 'ever dream this man?' },
    { u: 'dovakin', admin: 1, t: '4 months ago', a: '4mo', h: '12:59 AM', img: 'sign', alt: 'حصل خير — no one gets what they want' },
  ];

  const nav = [
    ['Home', 'home', 1], ['Create Post', 'plus'], ['ASCII Tools', 'term'], ['Leaderboard', 'trophy'],
    ['Posts', 'list'], ['Admin Console', 'shield'], ['About', 'info'], ['Contact', 'mail'],
    ['Profile', 'user'], ['Bookmarks', 'bookmark'],
  ];

  window.SC = {
    me: 'dovakin', posts, nav, icon, esc, isAr,
    badge: (p) => (p.admin ? '<span class="badge">Admin</span>' : ''),
    text(p) {
      let h = '';
      if (p.title) h += `<h2 class="pt${isAr(p.title) ? ' ar' : ''}" dir="auto">${esc(p.title)}</h2>`;
      if (p.body) h += `<p class="pb${isAr(p.body) ? ' ar' : ''}${p.big ? ' big' : ''}" dir="auto">${esc(p.body)}</p>`;
      return h;
    },
    media: (p) => (p.img ? `<img class="pm" src="img/${p.img}.png" alt="${esc(p.alt)}" loading="lazy">` : ''),
    excerpt: (p) => p.title || p.body || p.alt,
    actions: (p, labels = true) =>
      `<div class="acts">
        <button class="act like" aria-label="Like" aria-pressed="false">${icon('heart')}<span class="n">${p.likes || ''}</span></button>
        <button class="act save" aria-label="Save" aria-pressed="false">${icon('bookmark')}${labels ? '<span>Save</span>' : ''}</button>
        <button class="act" aria-label="Comment">${icon('comment')}${labels ? '<span>Comment</span>' : ''}</button>
      </div>`,
  };

  // like / save toggles work in every sample
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.act.like, .act.save');
    if (!b) return;
    const on = b.classList.toggle('on');
    b.setAttribute('aria-pressed', on);
    const n = b.querySelector('.n');
    if (n) { const v = (parseInt(n.textContent, 10) || 0) + (on ? 1 : -1); n.textContent = v > 0 ? v : ''; }
  });

  // sample switcher
  const files = ['01-refined', '02-log', '03-panes', '04-wall', '05-quiet', '06-index'];
  const here = location.pathname.split('/').pop().replace('.html', '');
  document.addEventListener('DOMContentLoaded', () => {
    const el = document.createElement('nav');
    el.className = 'samples';
    el.setAttribute('aria-label', 'Design samples');
    el.innerHTML = files.map((f, i) => `<a href="${f}.html" title="${f}"${f === here ? ' class="on" aria-current="page"' : ''}>${i + 1}</a>`).join('');
    document.body.appendChild(el);
  });
})();
