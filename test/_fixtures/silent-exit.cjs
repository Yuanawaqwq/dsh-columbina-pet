'use strict';
// 复现「静默 exit 0」：打印一点东西，然后正常退出，没有完成标记。
console.log('用例开始，然后 Promise 一直没结算……');
process.exit(0);
