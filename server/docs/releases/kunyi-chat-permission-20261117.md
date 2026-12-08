# Kunyi 上线审核后聊天接口验证

日期：2026-11-17（北京时间）。应用 Kunyi / AppKey 505486。

## 后台及授权现状

App Status 已为 Online。API Permission Group 仍只显示 SystemAPI / TestAPI（Active），没有聊天或商品业务权限组，页面未提供其独立申请操作。现有卖家访问令牌按数据库记录尚未过期。

新版开放平台搜索 chat 未找到结果，搜索 message 的 API 结果为 0；此结果只能说明当前公开目录没有检索到，不能断言平台不存在任何定向开放的聊天能力。

## 实际只读调用

使用服务器现有 AppKey/Secret 签名，凭据只留在服务器进程内存。聊天查询参数使用已授权卖家 ID，count=1，游标为当前时间；没有发送或修改任何聊天消息。

| 测试 | 结果 |
| --- | --- |
| TOP `alibaba.interaction.im.conversation.list.query`，`https://eco.taobao.com/router/rest` | HTTP 200；平台错误 29 / `isv.appkey-not-exists` / Invalid app Key |
| 同一会话列表接口，最新调用协议的正式入口 `https://gw.api.taobao.com/router/rest` | 同样 HTTP 200；29 / `isv.appkey-not-exists` |
| 新版 IOP `/alibaba/icbu/product/search/v2` 只读对照测试 | HTTP 200；`InsufficientPermission` |

聊天请求在 TOP 应用身份校验阶段被拒绝，未取得会话 ID，因此没有继续构造虚假的历史会话请求；历史消息读取未验证成功。上述结论不是“无聊天数据”，也不是令牌过期。不能将 HTTP 200 视为业务成功。

## 结论及后续

Kunyi 已上线，但当前凭据尚不能调用所查到的 TOP 聊天会话接口；审核通过没有自动开通聊天能力。TOP 不识别该新版 IOP AppKey。需向阿里确认此 GGS - ISV 应用应如何申请聊天/OKKI&TM 能力，是否有新版 IOP 对应接口或须另行开通 TOP 应用及相应权限。没有自动创建第二个应用或提交支持工单。

可供平台支持核查的接口名称：

- `alibaba.interaction.im.conversation.list.query`（会话列表）
- `alibaba.interaction.im.message.list.query`（历史消息）

## 官方文档

- https://developer.alibaba.com/docs/api.htm?apiId=69003
- https://developer.alibaba.com/docs/api.htm?apiId=69005
- https://developer.alibaba.com/docs/doc.htm?articleId=101617&docType=1&treeId=1

前两项属于官方文档的 OKKI&TM 类目，使用 TOP 网关及 TOP AppKey。文档标记“不需要授权”表示 session 非必传，不表示任何应用均有该接口权限。

## 官方文档复核与结论限定

进一步核查：

1. 新版 [Request API Permission](https://openapi.alibaba.com/doc/doc.htm#/?docId=54)，页面更新时间 2025-12-09：应用类别包含权限组；部分默认授予，部分需单独申请；在 App Overview -> API Permission Group 中点击 Apply，填写业务场景提交。Kunyi 当前页面仍只列出 SystemAPI、TestAPI，没有可申请的聊天权限组，因此尚无法按此自助流程申请聊天权限。
2. [GGS Open Platform Introduction](https://openapi.alibaba.com/announcement/index.htm#/announcement/detail?id=119&entitle=announcement&queryid=6&cntitle=%E5%85%AC%E5%91%8A)，2025-06-23：官方宣布旧 developer.alibaba.com 的文档、应用和数据陆续迁移新平台。因此旧 TOP 聊天文档存在，并不证明现在应另建一个旧平台应用。
3. 两个聊天 API 文档明确属于 OKKI&TM，使用 TOP 分配的 AppKey 和 TOP 网关；“不需要授权”只说明 session 不必传，并非任何 AppKey 均可访问。
4. 搜索到的外贸服务市场子市场接入指引为 2018 年文档，不把它当作当前 Kunyi 开通 OKKI&TM 的操作依据。

公开文档尚未明确：这两项聊天 API 是否对普通 GGS - ISV 应用开放、对应的新 IOP 路径/权限组、是否需要定向准入或关联/另行申请 TOP 凭据。不能将“另建 TOP 应用”写成已验证的必选步骤。

下一步应向平台提供 AppKey 505486、Online 状态、目前权限组、两个 API 名称，以及实际错误 29/isv.appkey-not-exists，要求确认当前准入路径、权限组及新旧网关/AppKey 对应关系；确认前不创建第二个应用。

## 权限列表更正

用户指出并经 full_page 快照复核：此前只检查到视口内两个 Active 权限组，没有完整读取下方行。完整页面还列出六个 Inactive、可 Apply 的权限组：ICBU-PRODUCT、ICBU-VIDEO、buyer-api group、ICBU-TRADE、Seller - Transaction & Fulfillment、ICBU Dropshipping Solution Api Group。因此“权限列表只有两组”的表述不准确，应为“已生效的只有两组，另有六组可以单独申请”。

ICBU-PRODUCT 的 Apply 可打开原因及可选附件表单，本轮仅检查表单，没有提交权限申请。商品接口应优先通过该组申请；聊天权限仍未在这六个组的名称及当前公开接口目录中找到，不能认定申请商品/交易组会自动获得聊天能力。

## 六项业务权限申请

用户明确要求全部申请后，已逐项用中文填写原因并提交六组权限；对于采购合作、分销模块，明确表述为计划开发能力，并请求平台确认准入条件，没有宣称已有相关合作资格。

最终页面状态快照：

| 权限组 | 状态 |
| --- | --- |
| ICBU-PRODUCT | Active |
| ICBU-VIDEO | Active |
| buyer-api group | Active |
| ICBU-TRADE | Active |
| Seller - Transaction & Fulfillment | Pending |
| ICBU Dropshipping Solution Api Group | Pending |

全部六项均已提交；后两项等待审核。此次没有提交用户要求手动提交的聊天技术支持工单，也没有执行商品、订单或聊天写操作。开通业务组后实际接口效果须另行验证，不能据此认定已取得聊天权限。

## 商品查询权限获批后的真实调用

用户要求验证 ICBU-PRODUCT 后，使用现有有效卖家授权执行只读 `/alibaba/icbu/product/search/v2` 查询，page_index=1、page_size=3。结果 HTTP 200、code=0、success=true，total_item=857、total_page=286，返回 3 条商品，说明商品查询业务权限已实际生效。

样本商品 ID 为 1601527475739（online/approved）、1601527342715（online/approved）、1601527473024（offline/approved）。未写入或修改商品；本轮仅验证查询，没有新增后台列表页面。
