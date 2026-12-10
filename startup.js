(function () {
  const status = document.getElementById('connection-status');
  const timeout = setTimeout(function () {
    status.textContent = '網頁功能載入逾時，請喺 Bluefy 開新分頁重試。';
  }, 8000);

  import('./studio.js?v=bluefy-startup-1').then(function () {
    clearTimeout(timeout);
  }, function (error) {
    clearTimeout(timeout);
    const description = error && error.message ? error.message : String(error);
    status.textContent = '網頁功能載入失敗。請截圖回報（' + description.slice(0, 180) + '）。';
  });
})();
