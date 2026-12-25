# 代理域名排查记录

> 排查日期：2026-03-16
> 排查方法：关闭油猴脚本，用 Playwright 浏览器逐个访问 `https://<代理域名>.proxy.ecnu.edu.cn/`，检查最终 URL 是否仍在 `*.proxy.ecnu.edu.cn` 下。
> 注意：未登录 WebVPN 时，部分正常域名会跳到 WebVPN 登录页或被路由到其他数据库，这是代理的会话行为，不代表脚本有问题。

## 知网新版首页检索故障（Edge 实测）

- 暂停油猴脚本后，在同一个 Edge 直接打开知网的 ECNU WebVPN 首页，仍能复现 `requestapi.min.js` 被 CORS 拦截。此前点击「检索」时，`ninitpage.min.js` 报 `window.isFileUploading is not a function`。知网原站的公开资源中，`requestapi.min.js` 定义了该函数。
- 知网首页的 `requestapi.min.js` 是 `type="module"`：浏览器对跨来源模块使用 CORS，请求默认不携带另一源的 Cookie。实测该请求在代理下收到 302；同一静态域的普通脚本按 no-cors 加载，携带 Cookie 并返回 200。这解释了首页资源加载差异，但不能据此推断同源检索接口的 403 原因。
- 在已登录 Edge 的代理首页，临时以 `crossOrigin=use-credentials` 加载同一模块，服务器返回 200 且允许该来源携带凭据，`window.isFileUploading` 恢复为函数。点击首页检索能够跳转到安全验证页，但随后仍发生验证循环。两版油猴脚本现已加入目标模块加载失败后的单次带凭据重试；该代码已通过离线测试，安装至 Edge 后的自动重试仍需实测。
- 知网原站的同一脚本资源返回 HTTP 200、JavaScript 和 `Access-Control-Allow-Origin: *`。在已登录的 Edge 中实际抓到，WebVPN 上的脚本请求返回 HTTP 302，跳到学校代理的会话更新入口，随后被 CORS 拦截。
- 「旧版入口」可以提交检索，「高级检索」也能打开，但代理路径会进入安全验证。高级检索实测中，两次滑块提交均返回 `success: true`，返回的检索文档均为 HTTP 200，并携带 WebVPN 和知网检索会话 Cookie。随后页面的 `advsearch/navidata` 与 `advsearch/advitems` 请求返回 403，出现新的挑战。再次采集时，第一次滑块返回验证码过期，第二次返回成功；其后的 `navidata` 仍为 403。DevTools 的实际请求 Cookie 表显示，这一次文档和 403 请求都携带了 WebVPN 与知网检索会话 Cookie，名称集合一致。此前“403 未携带关键 Cookie”的判断不成立，不能据此认定 Cookie 被浏览器过滤。相同 Edge 的知网原站校外登录会话访问同一接口返回 200。403 由知网高级检索脚本发起。查看知网公开脚本可知，navidata 的 POST 失败时会调用页面的验证处理函数，因此持续返回 403 会使页面再次发起验证。当前浏览器日志尚不能区分拒绝发生在知网还是 WebVPN 上游，具体原因仍待定位。
- 在同一 Edge 中对照高级检索的 navidata：原站与 WebVPN 均使用 POST，表单字段 dbcode 和 resource 的值一致。原站返回 200，WebVPN 在滑块通过后返回 403。当前会话中原站请求带有 Ecp_session，代理请求的 Cookie 名称列表中没有该项；这只是会话配置差异，尚不能证明它导致 403，不能复制或重放 Cookie 作为验证。
- 当前结论：循环路径已实测，403 的产生方与原因仍未确定。Cookie 名称一致不等于验证状态的值或上游会话一致；尚不能认定油猴修改可修复 403。
- 维护者在同一个 Edge 暂停脚本、使用知网原站「校外登录」后，完成下载前的验证码即可取得 PDF。排查代理时，应分别确认公开脚本资源是否通过代理正常返回 JavaScript、跨域响应头是否正确，以及检索服务是否能保留安全验证状态。

## 已修复的问题

| 原始域名 | 问题 | 修复方式 |
|---------|------|---------|
| `www.webofscience.com` | 代理内 302 → `webofscience.clarivate.cn`，该域名也在 mapping 中导致二次跳转循环 | 从 mapping 和 `@match` 移除 `webofscience.clarivate.cn` |
| `www.sciencemag.org` | 域名已改为 `www.science.org`，代理内部处理了跳转，但用户直接访问新域名时脚本不匹配 | 添加 `www.science.org` 到 `@match` 和 mapping |
| `www.opticsinfobase.org` | 域名已改为 `opg.optica.org`，同上 | 添加 `opg.optica.org` 到 `@match` 和 mapping |
| `dl.sciencesocieties.org` | 跳出代理到 `wiley.scienceconnect.io` | 从 mapping 和 `@match` 移除 |

## 跳出代理（代理服务器问题，非脚本问题）

以下域名经过二次验证（2026-03-16），确认是**代理服务器本身不支持或无法处理**。脚本正确导向了代理 URL，但代理服务器跳出。需要学校图书馆更新代理配置才能解决。

| 原始域名 | mapping 中的代理前缀 | 跳转目标 | 可能原因 |
|---------|---------------------|---------|---------|
| `onlinelibrary.wiley.com` | `onlinelibrary-wiley-com` | `wiley.scienceconnect.io` | Wiley 认证系统拒绝代理域名；HTTP 版本 504，HTTPS(-443) 版本跳出 |
| `ebookcentral.proquest.com` | `ebookcentral-proquest-com-443` | `about.proquest.com` | 跳到 ProQuest 产品介绍页 |
| `www.degruyter.com` | `www-degruyter-com` | `www.degruyterbrill.com` | 域名已改为 degruyterbrill.com |
| `www.oecd-ilibrary.org` | `www-oecd--ilibrary-org` | `www.oecd.org` | 域名已改，跳到 OECD 主站 |
| `sage.cnpereading.com` | `sage-cnpereading-com` | `sage.cnpereading.com` | 跳出代理回到原始域名 |
| `www.pnas.org` | `www-pnas-org` | 504 超时 / `pnas.scienceconnect.io` | HTTP 版本 504，HTTPS(-443) 版本跳出到 scienceconnect |

## 正常工作

### 外文数据库

| 原始域名 | 代理前缀 | 备注 |
|---------|---------|------|
| `www.sciencedirect.com` | `www-sciencedirect-com` | 自动升级到 -443 |
| `scifinder-n.cas.org` | `scifinder--n-cas-org-443` | 跳到 CAS SSO 登录，仍在代理内 |
| `www.jstor.org` | `www-jstor-org` | 需要 -443 版本才能正常工作 |
| `jcr.clarivate.com` | `jcr-clarivate-com-443` | 跳到 Clarivate 登录页，正常 |
| `esi.clarivate.com` | `esi-clarivate-com-443` | 同上 |
| `incites.clarivate.com` | `incites-clarivate-com-443` | 同上 |
| `research.ebsco.com` | `research-ebsco-com-443` | 正常 |
| `search.ebscohost.com` | `search-ebscohost-com` | 正常，自动升级到 -443 |
| `web.s.ebscohost.com` | `web-s-ebscohost-com-443` | 正常 |
| `www.reaxys.com` | `www-reaxys-com-443` | 正常 |
| `www.scopus.com` | `www-scopus-com` | 正常，自动升级到 -443 |
| `www.scival.com` | `www-scival-com-443` | 正常 |
| `pubs.acs.org` | `pubs-acs-org` | 自动升级到 -443 |
| `link.springer.com` | `link-springer-com` | 自动升级到 -443 |
| `www.tandfonline.com` | `www-tandfonline-com` | 自动升级到 -443 |
| `ieeexplore.ieee.org` | `ieeexplore-ieee-org` | 自动升级到 -443 |
| `dl.acm.org` | `dl-acm-org-443` | 正常 |
| `www.proquest.com` | `www-proquest-com-443` | 正常 |
| `academic.oup.com` | `academic-oup-com-443` | 未登录时路由到其他站点，需登录验证 |
| `www.nature.com` | `www-nature-com-443` | 同上 |
| `www.cambridge.org` | `www-cambridge-org-443` | 同上 |
| `mathscinet.ams.org` | `mathscinet-ams-org-443` | 同上 |
| `www.emerald.com` | `www-emerald-com-443` | Cloudflare 验证，仍在代理内 |
| `heinonline.org` | `heinonline-org` | 跳到 `home-heinonline-org-443`，正常 |
| `advance.lexis.com` | `advance-lexis-com` | 正常 |
| `bioone.org` | `bioone-org-443` | hCaptcha 验证，仍在代理内 |
| `www.annualreviews.org` | `www-annualreviews-org` | 自动升级到 -443，正常 |
| `pubs.rsc.org` | `pubs-rsc-org` | 自动升级到 -443 |
| `www.jove.com` | `www-jove-com` | 自动升级到 -443 |
| `www.iresearchbook.cn` | `www-iresearchbook-cn-443` | 正常 |
| `www.spiedigitallibrary.org` | `www-spiedigitallibrary-org` | hCaptcha 验证，仍在代理内 |
| `www.agu.org` | `www-agu-org-443` | 正常 |

### 中文数据库

| 原始域名 | 代理前缀 | 备注 |
|---------|---------|------|
| `www.cnki.net` | `www-cnki-net` | 自动升级到 -443，正常 |
| `kns.cnki.net` | `kns-cnki-net-443` | 验证码页面，仍在代理内 |
| `data.csmar.com` | `data-csmar-com-443` | 正常 |
| `www.wanfangdata.com.cn` | `www-wanfangdata-com-cn` | 自动升级到 -443，正常 |
| `www.drcnet.com.cn` | `www-drcnet-com-cn` | 自动升级到 -443，正常 |
| `www.bjinfobank.com` | `www-bjinfobank-com` | 正常（HTTP） |
| `law.wkinfo.com.cn` | `law-wkinfo-com-cn-443` | 正常 |

### 未登录时无法确认（需登录 WebVPN 后验证）

以下域名在未登录时跳到 WebVPN 登录页或路由到其他数据库，这是代理的正常会话行为，不一定代表有问题。

| 原始域名 | 代理前缀 | 未登录时的行为 |
|---------|---------|--------------|
| `www.sslibrary.com` | `www-sslibrary-com-443` | 路由到其他站点 |
| `edu.duxiu.com` | `edu-duxiu-com` | 重定向循环 |
| `www.pkulaw.cn` | `www-pkulaw-cn` | 路由到其他站点 |
| `www.pkulaw.com` | `www-pkulaw-com-443` | 行为不稳定 |
| `www.zhizhen.com` | `www-zhizhen-com` | 重定向循环 |
| `www.ncpssd.cn` | `www-ncpssd-cn-443` | 跳到 WebVPN 登录页 |
| `www.cnrds.com` | `www-cnrds-com-443` | 跳到 WebVPN 登录页 |
| `db.resset.com` | `db-resset-com-443` | 跳到 WebVPN 登录页 |
| `link.gale.com` | `link-gale-com-443` | 重定向循环 |
| `data.imf.org` | `data-imf-org-443` | 跳到 WebVPN 登录页 |
| `academic.eb.com` | `academic-eb-com-443` | 跳到 WebVPN 登录页 |
| `iopscience.iop.org` | `iopscience-iop-org` | 跳到 Radware 验证 |
| `pubs.aip.org` | `pubs-aip-org-443` | 导航失败 |
| `www.worldscientific.com` | `www-worldscientific-com` | 路由到其他站点 |
| `epubs.siam.org` | `epubs-siam-org` | 路由到其他站点 |
| `dlib.eastview.com` | `dlib-eastview-com` | 路由到其他站点 |
| `search.alexanderstreet.com` | `search-alexanderstreet-com-443` | 路由到其他站点 |
| `www.emis.com` | `www-emis-com-443` | 路由到其他站点 |

## 小众库补充测试（2026-03-16）

### 正常工作

| 原始域名 | 代理前缀 | 备注 |
|---------|---------|------|
| `data.cnki.net` | `data-cnki-net` | 自动升级到 -443 |
| `ecnu.dps.qikan.cn` | `ecnu-dps-qikan-cn-443` | 正常 |
| `jingdian.ancientbooks.cn` | `jingdian-ancientbooks-cn-443` | 正常 |
| `dh.ersjk.com` | `dh-ersjk-com` | 正常 |
| `www.pqdtcn.com` | `www-pqdtcn-com` | 自动升级到 -443，正常 |
| `www.incopat.com` | `www-incopat-com-443` | 正常 |
| `wisesearch6.wisers.net` | `wisesearch6-wisers-net-443` | 跳到 login-wisers-net-443，仍在代理内 |
| `guji.unihan.com.cn` | `guji-unihan-com-cn-443` | 正常 |

### 两次测试结果不一致

> 以下域名两次测试结果不一致。由于两个 Playwright agent 并行共用同一个浏览器，第二次测试可能受到干扰。**第一次（单独测试）的结果更可靠**。

| 原始域名 | 代理前缀 | 第一次结果（可靠） | 第二次结果（可能受干扰） |
|---------|---------|-----------|-----------|
| `www.blyun.com` | `www-blyun-com` | 正常 | 重定向循环 |
| `www.airitilibrary.cn` | `www-airitilibrary-cn-443` | 正常 | 跳到 proxy.ecnu.edu.cn |
| `ebooks.airitilibrary.cn` | `ebooks-airitilibrary-cn-443` | 正常 | site not found |
| `www.ding-xiu.com` | `www-ding--xiu-com` | 正常 | 跳出到 mg.nlcpress.com |
| `gujiku.unihan.com.cn` | `gujiku-unihan-com-cn-443` | 正常 | 路由到其他站点 |
| `www.cfrn.com.cn` | `www-cfrn-com-cn-443` | 正常 | 路由到其他站点 |
| `www.shidianguji.com` | `www-shidianguji-com-443` | 正常 | 跳到 proxy.ecnu.edu.cn |

### 代理服务器问题（非脚本问题）

| 原始域名 | 代理前缀 | 未登录时的行为 |
|---------|---------|--------------|
| `r.cnki.net` | `r-cnki-net` | 重定向循环 |
| `image.cnki.net` | `image-cnki-net-443` | 路由到其他站点 |
| `ref.cnki.net` | `ref-cnki-net-443` | WebVPN 报 "site not found" |
| `bz.nlcpress.com` | `bz-nlcpress-com` | WebVPN 报 "site not found" |
| `mg.nlcpress.com` | `mg-nlcpress-com` | 跳出代理到原站 `mg.nlcpress.com` |
| `luxun.nlcpress.com` | `luxun-nlcpress-com-443` | 路由到其他站点 |
| `www.cnbksy.com` | `www-cnbksy-com-443` | 路由到其他站点 |
| `c.wanfangdata.com.cn` | `c-wanfangdata-com-cn-443` | WebVPN 报 "site not found" |
| `cadal.edu.cn` | `cadal-edu-cn-443` | 导航失败 |
| `data.lilun.cn` | `data-lilun-cn` | 路由到其他站点 |
| `ssvideo.superlib.com` | `ssvideo-superlib-com-443` | Playwright 导航失败，未能确认 |

## 知网校外访问对照（2026-12-22）

- Edge 中关闭 Tampermonkey 后，从 `https://fsso.cnki.net/` 选择华东师范大学，进入 `idp.ecnu.edu.cn/idp/profile/SAML2/Redirect/SSO` 的学校登录表单。维护者手动登录后回到 `www.cnki.net`，页面显示华东师范大学机构身份。未记录登录参数或凭据。
- 该登录页与现有脚本处理的 `sso.ecnu.edu.cn/login` 不同；维护者确认两者使用相同的学校账号密码，但自动填写、授权回跳及失效后的重新登录尚未测试。
- 代码检查显示，两版脚本均映射知网原站；脚本启用、已配置凭据且开启自动跳转时，原站页面会被转到 WebVPN。手动模式不会自动跳转。本次校外登录实测时扩展关闭，未实测脚本开启后的行为。
- 先前 Edge 和 Safari 的 WebVPN 检索测试出现安全验证或循环；原因尚未确定。校外登录后的原站检索和下载曾由维护者手动验证，下载时可能需要验证码。
- 新建浏览器会话的知网首页动态显示“机构登录”；已登录的 Edge 页面显示学校名称。页面标识由脚本异步加载，加载失败或延迟时不能简单将缺失标识视为未登录；尚未验证会话过期、接口失败等情况下的表现。
- 知网校外访问入口的学校列表包含华东师范大学链接，指向该校 IdP 的 Shibboleth 登录流程。新会话的学校表单包含 `#username`、`#password` 和提交按钮；只验证了表单结构，尚未验证脚本自动填写、自动提交或登录回跳。
- 独立的应用内浏览器会话中，维护者手动完成学校登录并同意共享机构身份；首次进入知网首页显示“机构登录”，维护者再次刷新后显示学校名称。不能将一次页面显示“机构登录”直接认定为认证过期。
- 同一独立会话中，手动退出知网机构账户后，首页及刷新后显示“机构登录”；再次从校外访问入口选择学校，无须再次输入密码即回到知网并显示学校名称。该退出对照不等同于自然过期，尚未验证自然过期和加载失败的表现。
- 首页观察到登录时 `.ecp_header_unitName` 可见且含学校名称、`#ecpHideUnit` 隐藏；退出后前者为空、后者可见。这些是页面呈现信号，不能单独证明下载权限或区分初始化失败与会话失效。
- Edge 实测启用精简版脚本后，手动退出知网机构登录，在新标签打开知网首页，等待后恢复学校名称；此前将恢复直接归因于脚本并不严谨。后续对照中，退出后刷新约 6 秒内即恢复学校名称，而脚本最早约 10 秒才发起续登，说明至少该次恢复不由脚本续登触发。学校 IdP 会话仍有效，未覆盖学校会话过期后自动填表的真实流程，也未验证 PDF 下载。
- 代码及本地模拟测试：续登成功或失败均保留本标签页 15 分钟冷却；冷却到期本身不会触发定时重试，需重新加载或访问页面。新标签页状态独立。另在已登录的 Edge 原站高级检索中成功返回结果；该次检索未确认所在标签正处于冷却期。
- 实测发现隐藏验证码组件的父容器可能透明；续登检测须检查祖先可见性。FSSO 有时回到机构选择页，脚本仅对官方学校链接再尝试一次，并限制后续回跳。

## 排查结论

1. **脚本已修复 4 个问题**：WoS 二次跳转循环、Science/Optica 域名改名补充、sciencesocieties 移除
2. **确认 6 个跳出是代理服务器问题**：Wiley、ProQuest Ebook Central、De Gruyter、OECD、SAGE CNPeReading、PNAS
3. **并行测试干扰**：两个 Playwright agent 共用同一浏览器并行测试时，结果可能互相干扰。部分域名两次测试结果不一致，以第一次单独测试的结果为准。
4. **"路由到其他站点"不一定是问题**：WebVPN 代理有会话路由机制，部分结果可能是代理的正常行为，不代表脚本有问题。
5. **验证方法**：如需确认某个 mapping 是否真的有问题，应关闭油猴脚本后直接访问 `https://<代理域名>.proxy.ecnu.edu.cn/`，检查最终 URL 是否仍在 `*.proxy.ecnu.edu.cn` 下。
