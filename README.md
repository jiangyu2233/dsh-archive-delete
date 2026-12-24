# dsh-archive-delete

[GitHub 仓库](https://github.com/jiangyu2233/dsh-archive-delete) · [MIT License](LICENSE)

一个 DeepSeek Harness (`dsh`) 插件：在侧边栏会话行增加与归档键并列的**删除按钮**，并保留批量清理命令。

## 功能

- **侧边栏删除键**：每个会话行悬停时的操作栏和 `...` 菜单中都会出现垃圾桶“删除会话”按钮，与归档键并列。
- 点击删除键会先弹出确认框；确认后删除该会话，并在失败时显示原因。
- 同时提供批量命令：
  - `/delete-archived`：显示归档会话数量、可删除数量、正在运行被跳过的数量、磁盘目录数量。
  - `/delete-archived confirm`：永久删除所有处于“已归档”状态的冷会话。
- 删除范围：
  - `$DSH_HOME/sessions/**/<session-id>/` 会话日志目录
  - `workspace.json` 中工作区的 `sessionIds` 引用
  - 若该会话已归档，还会从 `archivedSessionIds` 移除
  - `storages/session_projcache/sessions/<session-id>.json` 投影缓存
  - 向 Web 客户端发送 `api-session/removed` 通知
- 正在运行的会话会先停止，并从运行时移除，然后删除；不再显示“对话正在运行”而拒绝删除。
- 不删除附件对象（附件按内容寻址，可能被其他会话共享），也不处理第三方插件自己的数据。

## 安装

### 从本地目录安装

在 DSH 源码仓库根目录执行：

```sh
pnpm dsh plugin --profile web add ./path/to/dsh-archive-delete
```

或者使用打包好的 tarball：

```sh
pnpm dsh plugin --profile web add ./dsh-archive-delete-0.2.1.tgz
```

安装后重启 DSH（或等待 profile 热更新），刷新页面即可看到侧边栏删除键和 `/delete-archived` 命令。

### 从 GitHub 安装

仓库已经发布到 GitHub，可以直接安装：

```sh
dsh plugin --profile web add github:jiangyu2233/dsh-archive-delete
```

本插件是纯 JavaScript，不需要 `prepare` 构建脚本，因此不需要 `allowBuilds` 权限。

## 使用

### 删除单个会话（侧边栏）

把鼠标移到侧边栏的会话行上，点击垃圾桶按钮；或者打开该行的 `...` 菜单选择“删除会话”。确认后该会话会被永久删除。

### 批量删除已归档会话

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
- 侧边栏删除键可删除任意冷会话（已归档或未归档）；批量命令只处理 `archivedSessionIds`。
- 不会自动删除其 fork 子会话或子代理会话。
- 删除 live 会话时会取消当前回合并移出运行时；这一步使用当前 DSH 版本的运行时结构，若结构不匹配会返回错误，避免只删除一半。

## 开发

```sh
node --test
```

## License

MIT
