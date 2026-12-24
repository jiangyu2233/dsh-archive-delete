# dsh-archive-delete

[GitHub 仓库](https://github.com/jiangyu2233/dsh-archive-delete) · [MIT License](LICENSE)

一个 DeepSeek Harness (`dsh`) 插件：新增 `/delete-archived` 命令，用来**永久删除所有已归档会话**。

默认只预览；只有带上 `confirm` 才会真正删除。

## 功能

- `/delete-archived`：显示归档会话数量、可删除数量、正在运行被跳过的数量、磁盘目录数量。
- `/delete-archived confirm`：永久删除所有处于“已归档”状态的冷会话。
- 删除范围：
  - `$DSH_HOME/sessions/**/<session-id>/` 会话日志目录
  - `workspace.json` 中工作区的 `sessionIds` 引用
  - `archivedSessionIds` 归档集合
  - `storages/session_projcache/sessions/<session-id>.json` 投影缓存
  - 向 Web 客户端发送 `api-session/removed` 通知
- 正在运行的会话会被跳过。重启 DSH 后再执行即可把它们变成可删除的冷会话。
- 不删除附件对象（附件按内容寻址，可能被其他会话共享），也不处理第三方插件自己的数据。

## 安装

### 从本地目录安装

在 DSH 源码仓库根目录执行：

```sh
pnpm dsh plugin --profile web add ./path/to/dsh-archive-delete
```

或者使用打包好的 tarball：

```sh
pnpm dsh plugin --profile web add ./dsh-archive-delete-0.1.0.tgz
```

安装后重启 DSH（或等待 profile 热更新）即可在输入框使用命令。

### 从 GitHub 安装

仓库已经发布到 GitHub，可以直接安装：

```sh
dsh plugin --profile web add github:jiangyu2233/dsh-archive-delete
```

本插件是纯 JavaScript，不需要 `prepare` 构建脚本，因此不需要 `allowBuilds` 权限。

## 使用

```text
/delete-archived
```

先看将被删除的数量和运行中跳过的数量。

```text
/delete-archived confirm
```

确认后永久删除。此操作不可恢复。

## 版本要求

- DSH：`>=0.2.0 <0.3.0`
- Node.js：`>=22.19.0`

## 限制

- 依赖内置 JSONL session persistence 的目录布局（`sessions/<project-key>/<session-id>/`）。如果部署使用了其他持久化后端，插件仍会清理 workspace/归档引用，但不一定能找到并删除日志文件。
- 只处理 `archivedSessionIds` 中的会话；不会自动删除其 fork 子会话或子代理会话。
- 如果归档会话仍处于 live 状态，插件会跳过，不会强行销毁运行中的 Agent/Session。

## 开发

```sh
node --test
```

## License

MIT
