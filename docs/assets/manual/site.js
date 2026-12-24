(() => {
  'use strict';

  const menu = document.querySelector('.compact');
  document.addEventListener('click', e => {
    if (!menu.contains(e.target) || e.target.closest('a')) menu.open = false;
  });
  const print = document.querySelector('.print');
  if (print) {
    print.hidden = false;
    print.addEventListener('click', () => window.print());
  }

  const toc = document.querySelector('.contents');
  if (toc) {
    const wide = matchMedia('(min-width: 1171px)');
    const links = [...toc.querySelectorAll('a')];
    const headings = [...document.querySelectorAll('article h2[id]')];
    const resize = () => { toc.open = wide.matches; };
    wide.addEventListener('change', resize);
    resize();
    let active;
    function indicate() {
      const y = document.querySelector('.mast').offsetHeight + 50;
      const index = headings.findLastIndex(h => h.getBoundingClientRect().top <= y);
      if (links[index] === active) return;
      active?.removeAttribute('aria-current');
      active = links[index];
      active?.setAttribute('aria-current', 'location');
    }
    if (headings.findLastIndex) {
      addEventListener('scroll', indicate, {passive: true});
      indicate();
    }
  }

  const dialog = document.querySelector('#search');
  if (!dialog.showModal) return;
  const trigger = document.querySelector('.search-button');
  const input = dialog.querySelector('input');
  const results = dialog.querySelector('.results');
  const status = dialog.querySelector('[role=status]');
  let index;
  const fold = text => text.normalize('NFKC').toLowerCase();
  function search() {
    if (!index) return;
    const words = fold(input.value.trim()).split(/\s+/).filter(Boolean);
    results.replaceChildren();
    if (!words.length) {
      status.textContent = 'キーワードを入力してください。例　基準設定、欠番、TSD20';
      return;
    }
    const hits = [];
    for (const item of index) {
      const { title, heading, body } = item;
      const label = fold(title + ' ' + heading);
      const text = fold(body);
      if (!words.every(w => label.includes(w) || text.includes(w))) continue;
      const score = words.reduce((s, w) => s + (label.includes(w) ? 2 : 0) + (text.includes(w) ? 1 : 0), 0);
      const at = Math.max(0, text.indexOf(words[0]) - 20);
      hits.push({item, score, at});
    }
    hits.sort((a,b) => b.score - a.score);
    status.textContent = hits.length ? hits.length + ' 件の検索結果' : '見つかりませんでした。別のキーワードでお試しください。';
    for (const {item, at} of hits) {
      const link = document.createElement('a');
      link.href = item.url;
      const label = document.createElement('strong');
      label.textContent = [item.title, item.heading].filter(Boolean).join('　/　');
      const snippet = document.createElement('small');
      snippet.textContent = (at ? '…' : '') + item.body.slice(at, at + 88) + (item.body.length > at + 88 ? '…' : '');
      link.append(label, snippet);
      results.append(link);
    }
    dialog.scrollTop = 0;
  }
  async function showSearch() {
    menu.open = false;
    dialog.showModal();
    input.select();
    if (!index) {
      status.textContent = '文書を読み込んでいます…';
      try {
        const response = await fetch(dialog.dataset.index);
        if (!response.ok) throw new Error(response.status);
        index = await response.json();
      } catch {
        status.textContent = '文書を読み込めません。通信を確認してもう一度開いてください。';
        return;
      }
    }
    search();
  }
  trigger.hidden = false;
  trigger.addEventListener('click', showSearch);
  input.addEventListener('input', search);
  input.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      dialog.close();
    }
    if (e.key === 'Enter') results.querySelector('a')?.click();
    if (e.key === 'ArrowDown') results.querySelector('a')?.focus();
  });
  dialog.addEventListener('click', e => {
    if (e.target === dialog || e.target.closest('a,button')) dialog.close();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') menu.open = false;
    if (e.key === '/' && !dialog.open && !e.isComposing && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      showSearch();
    }
  });
})();
