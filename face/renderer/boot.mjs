// One page, two roles: the face (default) or the caption card window next to the mini face.
const role = new URLSearchParams(location.search).get('role');
if (role === 'card') (await import('./card.mjs')).startCardWindow(window.ultron);
else await import('./app.mjs');
