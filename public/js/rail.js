(function () {
  const app = document.getElementById('app');
  const items = Array.from(document.querySelectorAll('.rail-item'));
  if (!app || !items.length) return;
  let previousView = app.dataset.view || 'chat';

  function show(view) {
    const currentView = app.dataset.view || 'chat';
    if (view !== currentView) previousView = currentView;
    app.dataset.view = view;
    items.forEach((b) => {
      const on = b.dataset.view === view;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    // mobile: leaving chat tab should not keep a conversation open
    if (view !== 'chat') app.classList.remove('chat-open');
    window.dispatchEvent(new CustomEvent('app:viewchange', { detail: view }));
  }

  items.forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
  document.querySelectorAll('.module-back').forEach((button) => {
    button.addEventListener('click', () => show(previousView === app.dataset.view ? 'chat' : previousView));
  });

  // Mirror unread count from the Chats tab onto the rail's Chat icon
  const total = document.getElementById('totalUnread');
  const badge = document.getElementById('railBadge');
  const unreadBadge = document.getElementById('unreadRailBadge');
  if (total && (badge || unreadBadge)) {
    const sync = () => {
      [badge, unreadBadge].filter(Boolean).forEach((item) => {
        item.textContent = total.textContent;
        item.classList.toggle('hidden', total.classList.contains('hidden'));
      });
    };
    new MutationObserver(sync).observe(total, { childList: true, characterData: true, subtree: true, attributes: true });
    sync();
  }
})();