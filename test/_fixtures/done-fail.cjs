'use strict';
// 退出码仍是 0，但完成标记自己报告有失败：父进程必须拦下。
console.log('##DSH-TEST-DONE## ' + JSON.stringify({ pass: 1, fail: 2 }));
