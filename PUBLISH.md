# 发布到插件市场

这个仓库已经准备到「一条命令就能发」的状态，剩下的只有需要你本人账号的两步：
`npm publish` 和向社区目录提 PR。下面按顺序写清楚。

## 0. 现状检查（已做）

- `package.json` 去掉 `private`，补了 `license: MIT`、`author`、`engines.dsh`（`>=0.2.2-0`），
  React 从 `dependencies` 挪到 `devDependencies`（运行时由宿主平台提供，不需要随包安装）。
- `LICENSE` 为 MIT；`files` 覆盖 lib、cordis.patch.yml、locale、docs、icon.svg、README、index.json。
- `npm pack --dry-run` 体积约 16 kB / 10 个文件，不含 `node_modules` 与测试脚本。
- `index.json` 是一份合法的 format-1 插件市场索引（已用 DSH 自带的
  `@deepseek-ai/dsh-plugin-market-index` 校验通过），图标以 `data:` 内联，单文件即可当索引源。

## 1. 发布 npm 包（必须由你执行）

```bash
cd D:/AIworkspace/dsh-session-notifier
npm login                 # 浏览器里完成一次登录
npm publish               # 发布 0.2.7（publishConfig.access = public）
```

发布后检查：

```bash
npm view dsh-session-done version
```

包名：原名 `dsh-session-notifier` 在 npm 上已被别人占用（v1.0.3，也是个会话通知插件），
所以改成了 `dsh-session-done`（2026-11-30 查证未被占用）。若哪天也被占，改成带作用域的
`@<你的 npm 用户名>/dsh-session-done`，并同步改 `index.json` 里的 `name` 与 `cordis.patch.yml` 的 `name`。

## 2. 发布后用 jsDelivr 当索引源（可选，但推荐）

包进了 npm 之后，`index.json` 自动可通过 CDN 访问，DSH 的 Discover 页可以直接把它加为索引源：

```
https://cdn.jsdelivr.net/npm/dsh-session-done/index.json
```

在 **Plugins → Discover → Index sources** 里加上这一行，就能在市场里看到「会话完成提醒」并一键安装。
这条路径不依赖任何人工审核，先发 npm 就能用。

## 3. 收录进社区目录（dshmarket 的官方列表）

`dshmarket` 的插件列表来自人工维护的 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)，
提一个 PR、在列表里加一条即可（站点和 market 会在一天内自动同步）。前提是先有一个公开的源码仓库，
所以顺序是：

1. 在 GitHub 建一个公开仓库（例如 `dsh-session-done`），把本目录推上去（不要推 `node_modules`）；
2. 仓库根放这份 README（市场会从中抓取介绍和截图）；
3. 到 awesome-dsh-plugin 的 README 里加一条指向该仓库的条目，提 PR；
4. 审核合并后，`dshmarket` 的搜索里就能搜到，安装命令是 `dsh plugin --profile web add dsh-session-done`。

## 4. 收尾

- 2026-11-30：`dsh-session-done@0.2.7` 已发布到 npm（账号 `7strings`，latest 标签指向 0.2.7）。
  注册表里的 `0.0.0-stage` 是 npm 暂存发布留下的占位版本，不用管它。
- 之后再发版：改 `package.json` 的 `version` → `npm publish` → 更新 `index.json` 里 `versions`
  的 `version` 与 `publishTimestamp`（`publishTimestamp` 是 Unix 秒）。
- `index.json` 里的 `engines.dsh` 与 `package.json` 的 `engines.dsh` 保持一致。
