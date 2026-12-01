# 测试约定

- 每个 `test/test-*.cjs` 在所有断言、异步步骤和清理完成后，调用 `require('./_done.cjs')(pass, fail)` 一次。
- `test/run.mjs` 只有在子进程退出码为 0、收到完成标记、且标记里的 `fail === 0` 时才判 PASS。
