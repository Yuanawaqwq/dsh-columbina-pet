'use strict';
// 永远不结算：靠父进程的 spawn timeout 杀掉。
setInterval(function () {}, 1000);
console.log('卡住了，不退出');
