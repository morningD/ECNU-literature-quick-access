# 数据库 PDF 下载模式参考

付费数据库的 URL 均指**原始域名**形式，用 `scripts/proxy-url.js` 转成 proxy 域名后访问；公开源直接访问。
`fetch-paper.sh` 自动带 cookie jar（`~/.config/get-paper/cookies.txt`）和浏览器 UA。

## 已验证模式（在 ECNU proxy 下实测通过）

### ACM Digital Library — `dl.acm.org`

- 论文页：`https://dl.acm.org/doi/{DOI}`
- PDF：`https://dl.acm.org/doi/pdf/{DOI}?download=true`
- Cookie：`_webvpn_key` + `ECNU` + ACM 域的 `JSESSIONID`（首次访问论文页后 cookie jar 自动带上）
- 成功特征：`200 application/pdf`

### IEEE Xplore — `ieeexplore.ieee.org` ✅（2026-10-05 curl 路线实测通过）

- 论文页：`https://ieeexplore.ieee.org/document/{arnumber}`；arnumber 从 `doi.org` 302 location 拿（`curl -sI https://doi.org/{DOI}` → `ieeexplore.ieee.org/document/{arnumber}/`）。注意 DOI 最后一段**不一定**是 arnumber
- **curl 三步流程**（缺一不可，否则 418）：
  1. `fetch-paper.sh <proxy论文页> /dev/null --page-only`（建 proxy JSESSIONID）
  2. `fetch-paper.sh <proxy>/stamp/stamp.jsp?tp=&arnumber={ID} /dev/null --page-only`（**预热：种 IEEE 许可 cookie**）
  3. `fetch-paper.sh <proxy>/stampPDF/getPDF.jsp?tp=&arnumber={ID}&ref= out.pdf --referer <stamp.jsp URL>`
- **IAB 页面内 fetch 路线对 IEEE 不可用**：stamp/stampPDF 端点对非导航请求一律 418（即使带 stamp Referer 和完整 cookie），IEEE 是目前已知唯一必须 curl 路线的库
- 418 响应体是 IEEE 会员配置 JS 页（`MEMBER_PROFILE_...` 开头），可据此识别

### ScienceDirect (Elsevier) — `www.sciencedirect.com` ⚠️ 有反爬挑战（2026-10 实测）

- 论文页：`https://www.sciencedirect.com/science/article/pii/{PII}`（PII 从 `doi.org` 解析的 location 拿：`linkinghub.elsevier.com/retrieve/pii/{PII}`）
- PDF 端点 `pdfft` **不能直接用**：需要点击时 JS 生成的一次性签名参数（`md5=`、`crtasolve=1&token=`），token 绑定浏览器环境，curl 复用 403；页面内 fetch 也返回 SPA 壳
- **自动下载路线：`scripts/iab/headless-download.mjs`**（无头 Chromium + cookie jar 注入 + 真实点击 + download 事件 saveAs，全程无弹窗；playwright 缺失时自动装到共享目录 `~/.config/get-paper/`）：
  ```bash
  node scripts/iab/headless-download.mjs \
    "https://www-sciencedirect-com-443.proxy.ecnu.edu.cn/science/article/pii/{PII}" pdfft out.pdf
  ```
- **重要教训（2026-10-05）**：对 SD 连续探测（多次导航/fetch/curl）会触发 Cloudflare "Request Verification"，**再升级为 proxy 出口 IP 级封锁**（页面显示 "There was a problem providing the content you requested"），持续数小时至一天。被封锁后唯一正确动作：停止尝试，等冷却（次日重试 headless-download）
- ECNU 订阅权限本身无问题（页面正文可正常渲染）

### Wiley — `onlinelibrary.wiley.com` / `conbio.onlinelibrary.wiley.com`（OA 已验证 ✅ 2026-10-05）

- **proxy 对 Wiley 无效**（302 到期刊子域时掉出代理；油猴映射也已移除），但 **OA 文章直连原始域即可**
- 端点真相（以 conbio 为例）：
  - `/doi/pdf/{DOI}` → 非真实点击一律返回文章页 HTML（curl/fetch/goto 全是）
  - `/doi/epdf/{DOI}` → 在线查看器（HTML 壳）
  - **`/doi/pdfdirect/{DOI}` → 真 PDF**（浏览器里由 iframe 加载，`performance.getEntriesByType('resource')` 可见）
- **推荐路径（零弹窗）**：IAB 或 Edge 打开文章页 → 页面内同源 `fetch('/doi/pdfdirect/{DOI}')` → 200 application/pdf → base64 经 localStorage 分块传出（详见 SKILL.md 方案 D）
- curl 直连 pdfdirect 会 403（Cloudflare），必须从已加载页面内 fetch

### Springer / Nature

- Springer：`https://link.springer.com/content/pdf/{DOI}.pdf`（DOI 原样含斜杠）
- Nature：论文页 `https://www.nature.com/articles/{article-id}`，PDF 即 `https://www.nature.com/articles/{article-id}.pdf`

### 中国知网 CNKI — `www.cnki.net` / `kns.cnki.net`

- 知网原站使用校外机构登录，不转 ECNU WebVPN；代理首页检索故障见 [代理排查记录](../../PROXY_CHECK.md#知网新版首页检索故障edge-实测)。
- get-paper 对 `kns.cnki.net/kcms2/article/abstract` 提供独立浏览器下载入口，复用 get-paper 学校凭据和独立知网会话，不依赖已有 Edge。具体命令、授权范围和人工验证码接力见 SKILL.md。
- 优先 PDF；页面加载后无 PDF 入口才尝试 CAJ。验证码、403、权限和网络错误不是回退依据。PDF 需 `pdftotext` 校验，CAJ 仅识别文件头，标记 `recognized_unverified`。
- 已实测独立浏览器通过学校认证、人工完成下载验证码，取得并校验期刊 PDF；另实测使用已保存会话下载并校验学位论文 PDF。CAJ 尚待真实场景验证。全文权限以实际页面为准。

### JCST — `jcst.ict.ac.cn`

- 中文和英文 DOI 文章链接，以及 `10.1007/s11390-…` DOI，可直接交给 `fetch-paper.sh`。标题先解析 DOI。
- 使用期刊文章页或期次目录中公开的正文文件。旧档案可按目录中的年、期、顺序和 DOI 编号定位。也可尝试期刊公开预览。下载结果须通过 PDF 解析，并在前三页找到匹配的 DOI 或 JCST 的 CSTR，才保存。

### PubMed Central（PMC 官方开放数据）

- 文章 URL 或 PMCID 可直接交给 `fetch-paper.sh`。标题先走现有多源解析，DOI 再由 [PMC ID Converter](https://pmc.ncbi.nlm.nih.gov/tools/id-converter-api/) 映射到 PMCID。可用 `GET_PAPER_NCBI_EMAIL` 提供维护者联系邮箱。
- 从 [PMC 官方开放数据](https://pmc.ncbi.nlm.nih.gov/tools/pmcaws/) 查找与版本化 PMCID 同名的正文 PDF，排除补充材料。未指定版本时选最新可用的正文 PDF。收录在 PMC 的论文不一定有开放数据 PDF，缺失时继续尝试其他公开渠道。

### OpenReview（公开论文无需 proxy）

- 论文页：`https://openreview.net/forum?id={id}`；PDF：`https://openreview.net/pdf?id={id}`。
- 在交互式终端运行 `bash setup.sh --openreview`（Windows 用 `setup.ps1 -OpenReview`），凭据保存在独立的系统凭据存储中；首次下载自动安装官方客户端至共享虚拟环境。
- `fetch-paper.sh` 使用论文 ID 调用已认证的 API v2，404 时尝试 API v1。受限论文需要相应账户权限；429 时等待冷却，登录不保证免于限流。
- **MFA 限制**：API 自动/批量登录暂不支持多因素认证（Multi-Factor Authentication, MFA），启用 MFA 会直接报错 `OpenReview login failed`，使用前需先在 OpenReview 账号设置中关闭 MFA。
- 已用真实账号从 [Attention Is All You Need](https://openreview.net/forum?id=2q334K-GjaL) 的论文页下载，并通过 PDF 文件头与 `pdftotext` 检查。

### arXiv（无需 proxy）

- `https://arxiv.org/pdf/{id}` 直接公开下载。

## 通用兜底（无固定模式的库）

1. `--page-only` 拿论文页 HTML
2. 在 HTML 里搜 PDF 链接特征：`href="[^"]*(pdf|pdfft|getPDF|download)[^"]*"`
3. 相对链接补全域名 → `proxy-url.js` 转换 → `fetch-paper.sh` 下载
4. 返回 HTML 而非 PDF 时，检查链接是否需要 JS 渲染——此时改用浏览器自动化在页面上定位真实 PDF 请求 URL

## 跳出代理的数据库（proxy 服务器问题，2026-03 实测）

以下域名经 proxy 访问会跳出代理域，**curl 拿不到**，需要改用其他渠道：

| 域名 | 行为 | 替代方案 |
|---|---|---|
| `onlinelibrary.wiley.com` | 302 到期刊子域（如 `conbio.`）时掉出代理 | OA 文章直连原始域 + 页面内 fetch `pdfdirect`（见上）；付费文章找 OA 副本或手动 |
| `ebookcentral.proquest.com` | 跳到 about 页 | 手动 |
| `www.degruyter.com` | 域名已改 degruyterbrill.com | 用新域名重试转换 |
| `www.pnas.org` | 504 / 跳出 | PNAS 有 OA 政策，查 OA 副本（`resolve.mjs doi`） |
| `sage.cnpereading.com` | 跳回原域名 | 手动 |

## proxy 兼容性速查（正常工作的主要库）

IEEE、ACM、ScienceDirect、Springer、CNKI、万方、Web of Science、Scopus、JSTOR（需 -443）、Taylor & Francis、ACS、RSC、Annual Reviews、Cambridge、Optica、SPIE（有 hCaptcha）、Emerald（Cloudflare）完整清单见本仓库根目录的 `PROXY_CHECK.md`（skill 目录的上级）。

## 验证注意

- 文件头 `%PDF-` 不够：xref 损坏的 PDF `file` 命令查不出来，必须 `pdftotext` 解析（`fetch-paper.sh` 已内置）。
- 成功响应的 content-type 应为 `application/pdf`；`text/html` 说明拿到的是页面或错误页。
