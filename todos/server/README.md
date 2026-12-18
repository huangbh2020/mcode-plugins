# Mcode Todos 同步服务端

零外部 npm 依赖（Node.js >= 18），通过 HTTP Basic Auth（账号 + 密码）按用户隔离存储任务与图片附件。

## 启动方式

```bash
# 方式一：预设账号密码（推荐个人使用）
SYNC_USERS="myname:mypassword" PORT=8787 node sync-server.mjs

# 方式二：允许新账号首次连接时自动注册
ALLOW_REGISTER=true PORT=8787 node sync-server.mjs
```

生产环境建议配合 Nginx 开启 HTTPS 反向代理（`client_max_body_size 30m;`）。
