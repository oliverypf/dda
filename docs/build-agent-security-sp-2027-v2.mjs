import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  auditDeckSpec,
  buildPresentationBuffer,
  checkDeckPreviewLayout,
  renderDeckPreviewHtml
} from '../runtime/src/presentation-builder.mjs';

const DECK_SPEC = {
  title: '小艺智能体安全 SP 2027',
  subtitle: '身份 · 数据 · 权限三线一体：从「能干活」到「敢授权」',
  author: '终端BG 安全与隐私',
  date: '2026-12',
  theme: 'huawei-exec',
  footer: '小艺智能体安全 SP 2027 · 内部',
  slides: [
    // 1. Cover
    {
      layout: 'cover',
      title: '小艺智能体安全 SP 2027',
      subtitle: '身份 · 数据 · 权限三线一体：从「能干活」到「敢授权」',
      author: '终端BG 安全与隐私',
      date: '2026-12',
      tags: ['SP 2027', '智能体安全', '身份·数据·权限'],
      notes: '开场一句话：2026 年小艺已经从「只说不做」走到「代你执行」，2000+ 智能体、500+ 伙伴 Skill 已接入；2027 年要回答的问题不再是能不能做，而是用户敢不敢授权、政企敢不敢采购。本稿聚焦身份、数据、权限三条线，最后请领导拍板四件事。'
    },

    // 2. Agenda
    {
      layout: 'agenda',
      title: '汇报五段：从风险到拍板',
      items: [
        { number: '01', title: '威胁与业务紧迫性', detail: '范式换代、三线穿透攻击链、竞争差异化与合规窗口' },
        { number: '02', title: '目标架构与核心机制', detail: '三年阶梯、五层控制面（P1–P5）及身份/数据/权限三线机制' },
        { number: '03', title: '现状基线与差距排序', detail: '已有底牌与当前短板对比，三个 P0 连接件差距排序' },
        { number: '04', title: '2027 BP 实施路线', detail: '四季度硬交付、存量平滑迁移、六条工作流与覆盖率对账' },
        { number: '05', title: '投入、取舍与拍板', detail: '0.86 亿四项拆解与 6 团队分工、五条不做与四项决策请求' }
      ],
      notes: '五段式：先讲为什么现在必须做以及业务价值，再讲做成什么样，然后诚实对比现状成绩与短板，第四段给可审计的季度路线与存量迁移规则，最后把资源拆解、边界代价和四项决策摆上桌面请拍板。'
    },

    // 3. Section 01
    {
      layout: 'section',
      number: '01',
      title: '威胁与业务紧迫性',
      subtitle: '看得见的攻击链与合规窗口，讲清为什么 2027 年不能再等',
      notes: '第一段用三条证据建立紧迫感：范式换代导致高价值场景受限于信任、间接注入已形成三线穿透闭环、以及华为独有底座与合规窗口期。'
    },

    // 4. Paradigm comparison (+ business value row)
    {
      layout: 'comparison',
      kicker: '01 / 威胁与紧迫性',
      title: '从「只说不做」到「代你执行」，风险放大一个量级',
      leftHeading: 'Copilot 范式（2023—2025）',
      rightHeading: 'Agent 范式（2026—）',
      pairs: [
        { topic: '交互', left: '问一句答一句', right: '一句话跨应用闭环' },
        { topic: '身份', left: '单一用户会话', right: '用户 + Agent + Skill 多层委托' },
        { topic: '权限', left: '应用静态授权', right: '运行时按 L1–L4 能力风险分级' },
        { topic: '数据', left: '单轮上下文', right: '记忆、RAG、跨 Agent 长链路' },
        { topic: '失败代价', left: '答错重问', right: '越权支付、误删、S3/S4 外泄' },
        { topic: '业务解锁', left: '辅助问答（低客单）', right: '金融/出行/政企闭环（需「敢授权」）' }
      ],
      takeaway: '同一套用户信任承载的风险面已换代：授权模型必须升级到「委托链级」，才能放开高价值业务闭环',
      notes: '强调不是安全部门自造需求，而是授权粒度必须换代。没有委托链级授权，金融、出行、政企文档这些高价值闭环业务就不敢放开自动化。'
    },

    // 5. Attack chain (concrete story + 3-line mapping, clean 6-node LR flow)
    {
      layout: 'flowchart',
      kicker: '01 / 攻击链实例',
      title: '一条间接注入即可穿透身份、权限与数据三道门',
      direction: 'LR',
      nodes: [
        { id: 'u', label: '用户正常意图', detail: '「帮我改签并订酒店」', kind: 'start', tone: 'secondary' },
        { id: 'inj', label: '间接提示注入', detail: '恶意邮件/网页藏匿指令', kind: 'process', tone: 'warning' },
        { id: 'id', label: '身份线失守', detail: '冒用用户凭证（ASI03）', kind: 'process', tone: 'danger' },
        { id: 'perm', label: '权限线失守', detail: '越权调预订/支付（ASI02）', kind: 'process', tone: 'danger' },
        { id: 'data', label: '数据线失守', detail: '读 S3 行程并投毒（ASI06）', kind: 'process', tone: 'danger' },
        { id: 'exfil', label: '资产/隐私外泄', detail: '单跳合法，合起来越权', kind: 'end', tone: 'danger' }
      ],
      edges: [
        { from: 'u', to: 'inj', label: '读取外部内容' },
        { from: 'inj', to: 'id', label: '劫持目标' },
        { from: 'id', to: 'perm', label: '继承长令牌' },
        { from: 'perm', to: 'data', label: '无分级护栏' },
        { from: 'data', to: 'exfil', label: '静默外传' }
      ],
      callout: '2027 破局点：在「身份签名+受众绑定 → 权限 L1–L4 分级 → 数据 S3/S4 护栏」任一闸门即可截断攻击链',
      notes: '以“帮我改签并订酒店”为例：恶意邮件里的隐藏指令劫持了 Agent 计划，依次穿透身份（继承用户长令牌）、权限（越权调预订/支付）、数据（读取 S3 行程并外传）三道门。每一跳单独看都合法，合起来就是越权，必须靠三线打通的委托链治理。'
    },

    // 6. Competitive benchmark + business/compliance window
    {
      layout: 'cards',
      kicker: '01 / 竞争对标与合规窗口',
      title: '对标四家：华为差异化在设备等级、机密云与政企准入',
      cards: [
        {
          badge: '端侧+私有云',
          title: 'Apple',
          tone: 'secondary',
          body: '端云协同：端侧模型加私有云计算。',
          bullets: ['App Intents 白名单', '云侧声明可审计', '跨应用协作偏弱']
        },
        {
          badge: '权限弹窗',
          title: 'Android',
          tone: 'secondary',
          body: '端侧模型，沿用应用级权限。',
          bullets: ['复用应用沙箱', '缺 Agent 级委托链', '跨应用靠约定']
        },
        {
          badge: '授权成规范',
          title: 'MCP 生态',
          tone: 'emerald',
          body: '2026-07 规范：OAuth 2.1 加受众绑定。',
          bullets: ['强制校验 aud', '防混淆代理攻击', '工具面标准化']
        },
        {
          badge: '身份可验',
          title: 'A2A v1.0',
          tone: 'emerald',
          body: 'AgentCard 走 JWS 签名，可验真伪。',
          bullets: ['卡片签名必验', '任务态可审计', '委托链可透传']
        }
      ],
      takeaway: '华为独有 SL1–SL5、S0–S4 与 HPIC 三张底牌；2027 绑进委托链，既过欧盟 AI Act/国内标识合规，更成政企大单准入壁垒',
      notes: '别人拼协议合规，华为独有设备安全等级、数据分级和 HPIC 机密空间。把这三张底牌绑进 Agent 委托链，不仅满足欧盟 AI Act（2026-08 起生效）和国内标识办法，更能直接转化为政企/金融客户采购的差异化准入优势。'
    },

    // 7. Section 02
    {
      layout: 'section',
      number: '02',
      title: '目标架构与核心机制',
      subtitle: '三线一体：谁在代谁、能碰什么数据、能动什么手脚',
      notes: '第二段是全稿重心：先用三年阶梯定节奏，再给五层控制面，然后身份、数据、权限三条线逐条深潜。'
    },

    // 8. 3-year ladder
    {
      layout: 'flow',
      kicker: '02 / 三年阶梯',
      title: '三年阶梯：2027 年把三线打通成一条委托链',
      steps: [
        { label: '2026', title: '补齐单点', detail: '已交付：AgentID、用户级专属沙箱、CLI 命令风险分级、提示词注入防护。单点可控，但互不相连。' },
        { label: '2027', title: '三线打通', detail: '本规划重点：AgentID + 签名卡片 + 受众绑定令牌 + 委托链审计，把身份、数据、权限串成可执行策略。' },
        { label: '2028', title: '全域强制', detail: '生态级强制：全设备形态、全 Skill 供应链、企业 MDM 与双审批成为默认配置。' },
        { label: '2029', title: '自适应', detail: '风险自学习与自动降权，对外输出标准，形成生态事实标准与合规背书。' }
      ],
      callout: '2027 年的唯一主题是「打通」：不追求新增孤立能力，而让已有能力互相校验',
      notes: '2026 做的是点，2027 做的是线。如果 2027 只继续加单点，2028 全域强制会因为缺连接件而返工。'
    },

    // 9. Architecture (Fixed: P1-P5 labels, L1-L4 risk tiers)
    {
      layout: 'architecture',
      kicker: '02 / 分层控制面',
      title: '目标架构：五层控制面（P1–P5）把「谁在代谁做什么」钉死',
      layers: [
        {
          id: 'p1',
          title: 'P1 用户与设备',
          tone: 'secondary',
          nodes: [
            { id: 'n_hw', label: '华为账号', detail: '统一身份源' },
            { id: 'n_sl', label: '设备安全等级', detail: 'SL1–SL5' },
            { id: 'n_bio', label: '在场与生物识别', detail: '确认入口' }
          ]
        },
        {
          id: 'p2',
          title: 'P2 入口与调度',
          tone: 'secondary',
          nodes: [
            { id: 'n_chat', label: '小艺主对话', detail: '意图捕获' },
            { id: 'n_minus', label: '负一屏状态机', detail: '任务回传' },
            { id: 'n_app', label: '应用内拉起', detail: 'Function 组件' },
            { id: 'n_hub', label: '智能体广场', detail: '分发入口' }
          ]
        },
        {
          id: 'p3',
          title: 'P3 身份与凭证（新建）',
          tone: 'accent',
          nodes: [
            { id: 'n_reg', label: 'Agent Registry', detail: '全局 AgentID', emphasis: true },
            { id: 'n_card', label: 'AgentCard 签名', detail: 'JWS+RFC 8785', emphasis: true },
            { id: 'n_tok', label: '委托令牌服务', detail: 'RFC 8693/8707', emphasis: true },
            { id: 'n_rev', label: '生命周期与吊销', detail: '密钥轮换', emphasis: true }
          ]
        },
        {
          id: 'p4',
          title: 'P4 数据与上下文',
          tone: 'emerald',
          nodes: [
            { id: 'n_cls', label: '数据分级', detail: 'S0–S4 标签' },
            { id: 'n_ctx', label: '上下文记忆护栏', detail: '防投毒与外泄' },
            { id: 'n_hpic', label: 'HPIC 机密空间', detail: '云侧隔离' },
            { id: 'n_sync', label: '跨设备同步策略', detail: '标签≤设备等级' }
          ]
        },
        {
          id: 'p5',
          title: 'P5 执行与工具',
          tone: 'warning',
          nodes: [
            { id: 'n_sbx', label: 'Skill 运行沙箱', detail: '禁主动外联' },
            { id: 'n_risk', label: '工具风险分级', detail: 'L1–L4 四级' },
            { id: 'n_a2a', label: 'A2A 双向认证', detail: 'onAuth/authorize' },
            { id: 'n_brk', label: '熔断与人工确认', detail: '关键步阻断' }
          ]
        }
      ],
      sidebar: {
        title: '治理与审计（贯穿）',
        tone: 'secondary',
        items: [
          { label: '策略中心', detail: '统一策略下发' },
          { label: '审计溯源', detail: '委托链 trace' },
          { label: '红队评测', detail: '持续攻击面验证' },
          { label: '合规映射', detail: '办法与标准对齐' }
        ]
      },
      callout: 'P3（身份与凭证控制面）是 2027 年唯一需要新建的层，其余四层已有底座能力，只需接入统一策略',
      notes: '注意层编号改用 P1–P5，与权限线的 L1–L4 风险等级明确区分。P1 提供设备等级与在场证明，P2 是流量入口，P3 是唯一新建的控制面（注册、验签、委托令牌、吊销），P4 管数据标签与 HPIC，P5 管 L1–L4 工具执行与熔断，右侧治理面贯穿五层。'
    },

    // 10. Sequence (Tightened to 8 crisp steps + 60ms latency budget callout)
    {
      layout: 'sequence',
      kicker: '02 / 跨应用调用与时延预算',
      title: '一次 A2A 跨应用调用：每一跳都带身份、受众与时延预算',
      actors: [
        { id: 'user', label: '用户', tone: 'secondary' },
        { id: 'xiaoyi', label: '小艺客户端', tone: 'accent' },
        { id: 'sts', label: '委托令牌服务', tone: 'accent' },
        { id: 'agent', label: '第三方 Agent', tone: 'emerald' },
        { id: 'cap', label: '敏感能力/数据', tone: 'warning' }
      ],
      messages: [
        { from: 'user', to: 'xiaoyi', label: '1. 发起跨应用任务（含在场证明）' },
        { from: 'xiaoyi', to: 'sts', label: '2. 申请委托令牌（sub/act 分离）' },
        { from: 'sts', to: 'xiaoyi', label: '3. 签发受众绑定短令牌（aud）', style: 'dashed' },
        { from: 'xiaoyi', to: 'agent', label: '4. A2A 调用 + JWS 签名卡片' },
        { from: 'agent', to: 'sts', label: '5. 校验签名、aud 与委托链' },
        { from: 'agent', to: 'cap', label: '6. 按 L1–L4 与 S0–S4 执行' },
        { from: 'cap', to: 'agent', label: '7. 返回结果 + 异步审计事件', style: 'dashed' },
        { from: 'xiaoyi', to: 'user', label: '8. 呈现结果、审计 ID 与撤销', style: 'dashed' }
      ],
      callout: '体验底线 P95 增量 ≤60ms：验签 8ms + 令牌交换 18ms + 策略/上下文护栏 24ms + 审计异步落盘（端侧缓存命中 <15ms）',
      notes: '精简为 8 步，突出 subject/actor 分离与受众绑定。特别把 60ms 时延预算拆开写明：端侧公钥和短令牌缓存命中时实际增量 <15ms，审计事件异步落盘不阻塞主链路，提前回答体验侧关切。'
    },

    // 11. Data line (Fixed: S0 footnote, 证件与金融 S1/S2 -> 不适用)
    {
      layout: 'table',
      kicker: '02 / 数据线',
      title: '数据线：S0–S4 分级决定 Agent 能碰什么、在哪碰',
      columns: ['能力场景', 'S1/S2 低中危', 'S3 高危', 'S4 严重', '设备等级门槛'],
      colWidths: [1.8, 1.7, 2.2, 2.0, 1.3],
      rows: [
        ['日程与提醒代办', '允许自动化', '允许，需用户在场', '禁止进入上下文', '本机 SL4'],
        ['文档与邮件摘要', '允许', '本地优先，端侧摘要', '仅本机，不上云', '本机 SL4'],
        ['位置与行程', '允许，模糊化', '单次授权，精度降级', '禁止进入上下文', '本机 SL4'],
        ['证件与金融', '不适用（脱敏仅查）', '禁止自动化，人工完成', '仅 TEE/HPIC 内闭环', 'SL5 + HPIC'],
        ['企业文档（受管端）', '按企业策略', 'MDM 双审批', '禁止出境/外传', '受管 SL4']
      ],
      summary: '铁律：跨设备沿用「数据标签 ≤ 设备安全等级」，Agent 不得绕过；S0 公开数据不设限，S3/S4 护栏在 Prompt 组装前生效',
      notes: '设备分级和数据分级是鸿蒙现成的，Agent 的问题是绕过了它。2027 年把标签透传到上下文层，护栏在 Prompt 组装前强制拦截，不靠模型自觉；S0 为公开数据不限制，证件与金融不涉及 S1/S2 原文，仅允许脱敏查询。'
    },

    // 12. Permission line
    {
      layout: 'table',
      kicker: '02 / 权限线',
      title: '权限线：L1–L4 风险分级替代「一刀切弹窗」',
      columns: ['风险等级', '典型能力', 'C 端授权方式', 'B 端授权方式', '2027 目标'],
      colWidths: [1.2, 2.1, 2.2, 2.0, 1.5],
      rows: [
        ['L1 低危', '查询、朗读、提醒', '免打扰放行', '策略放行 + 日志', '覆盖 100%'],
        ['L2 中危', '发消息、改日程、下单', '首次确认，可撤销', '部门策略 + 留痕', '覆盖 100%'],
        ['L3 高危', '转账、证件、删除、安装', '强制用户手动完成关键步', '双人审批 + MDM', '自动化阻断 100%'],
        ['L4 极高危', '未成年人、医疗、司法', '禁止自动化', '禁止自动化', '列入红线清单']
      ],
      summary: 'C/B 严格分治：企业双审批只落在受管设备与 MDM 场景，绝不下放到消费者设备，避免弹窗地狱',
      notes: '这一页挡住一个常见错误：把企业治理手段直接搬到 C 端会导致体验崩塌。通过 L1–L4 分级，C 端用“首次确认+可撤销+关键步手动”，B 端才用双审批与 MDM。'
    },

    // 13. Section 03
    {
      layout: 'section',
      number: '03',
      title: '现状基线与差距排序',
      subtitle: '先承认已有的底牌，再直面当前短板与根因，按依赖顺序补齐',
      notes: '第三段必须诚实：既展示已有生态与安全底牌，也直接亮出当前的连接件短板，不把建议口径当测量值。'
    },

    // 14. Baseline metrics (Upgraded: 2 strengths + 2 gaps contrast!)
    {
      layout: 'metrics',
      kicker: '03 / 现状基线与短板',
      title: '现状：生态与单点底座已成，但三线连接件严重滞后',
      metrics: [
        { value: '2000+', label: '鸿蒙智能体接入小艺', detail: '含 500+ 伙伴精选 Skills，生态已成形', badge: '已有底牌', tone: 'secondary' },
        { value: '99%', label: '应用支持安全访问机制', detail: '累计拦截 240 亿次不合理权限索取', badge: '已有底牌', tone: 'secondary' },
        { value: '~30%', label: '身份卡片强制签名覆盖', detail: '建议口径：多数存量缺上架验签闸门', badge: '核心短板', tone: 'danger', emphasis: true },
        { value: '~20%', label: '跨 Agent 委托链审计', detail: '建议口径：缺统一 trace 与审计模型', badge: '核心短板', tone: 'danger', emphasis: true }
      ],
      bullets: [
        '底座已验证：HarmonyOS 6 星盾安全访问、SL1–SL5、HPIC 与小艺 Claw 国家级智库认证已就位',
        '最大风险是「生态跑得比连接件快」：跨应用委托、卡片验签与 S3/S4 上下文护栏尚未闭环'
      ],
      takeaway: '2027 年不需要推倒重来，关键是用最短路径把 30% 签名与 20% 审计这两块短板拉齐',
      notes: '左右对比一眼看清：左边两张是 2025–2026 公开口径的真实底牌，右边两张是当前最痛的短板（标明建议口径，Q1 资产盘点后校准）。生态规模越快，补齐连接件越紧迫。'
    },

    // 15. Gap prioritization
    {
      layout: 'table',
      kicker: '03 / 差距排序',
      title: '差距排序：三个 P0 全是「连接件」缺失',
      columns: ['优先级', '差距', '根因依赖', '对标标准', '关闭标准'],
      colWidths: [0.8, 2.5, 1.9, 1.9, 1.9],
      rows: [
        ['P0', '委托链无 subject/actor 分离与受众绑定', '令牌服务缺统一实现', 'RFC 8693/8707 / MCP 2026-07', '新上架 100% 用绑定令牌'],
        ['P0', 'AgentCard 未强制签名，身份可仿冒', '签名验签未进上架闸门', 'A2A v1.0 JWS + RFC 8785', '签名覆盖 100%，禁过期密钥'],
        ['P0', 'S3/S4 数据进上下文无标签护栏', '上下文层无分级透传', 'S0–S4 分级 / BLP 模型', 'S3/S4 上云拦截率 100%'],
        ['P1', '风险分级只覆盖 CLI，未覆盖 A2A/HTTP/MCP', '能力元数据未统一', 'OWASP ASI02 / 内部基线', '统一能力清单覆盖工具面'],
        ['P1', '企业治理与 C 端体验混用', '缺 MDM 策略面与双审批', 'ISO/IEC 42001', '3 家标杆企业客户验收'],
        ['P1', '跨 Agent 调用缺统一 trace 与审计', '无统一审计事件模型', '生成式 AI 办法 / ISO 42001', '委托链审计覆盖 95%']
      ],
      summary: '排序铁律：三个 P0 决定了跨应用委托是否可信；P0 不关，P1 做了也会返工',
      notes: '三个 P0 都不是新造孤立能力，而是缺连接件——令牌怎么传、卡片怎么验、标签怎么透传。根因依赖决定先后顺序。'
    },

    // 16. Section 04
    {
      layout: 'section',
      number: '04',
      title: '2027 BP 实施路线',
      subtitle: '先试点后放量：Q1 立标准，Q2 见效果，Q3 全生态，Q4 拿背书',
      notes: '第四段落到可执行：每季度一个可审计硬交付，并明确 2000+ 存量生态的平滑过渡规则。'
    },

    // 17. Quarterly rhythm (Fixed: name 3 pilots in Q2 + legacy migration rule in callout)
    {
      layout: 'flow',
      kicker: '04 / 季度节奏与迁移规则',
      title: '四季度节奏：每季度一个可审计硬交付',
      steps: [
        { label: 'Q1', title: '盘点与标准', detail: '存量 Agent/Skill 清单 100% 分级打标，发布安全基线 v1 与红线清单，身份与令牌标准定稿。' },
        { label: 'Q2', title: '核心闸门+试点', detail: '强制签名与绑定令牌上线；跑通「跨应用行程、资产操作、企业文档」三大高风险试点并出对比数据。' },
        { label: 'Q3', title: '生态强制', detail: '新上架全量接入安全基线，Skill 供应链签名与运行时验签，L1–L4 熔断与自动降权上线。' },
        { label: 'Q4', title: '红队与背书', detail: '红队演练注入/提权/供应链，外部复测与体系认证，年度复盘与 2028 全域强制输入。' }
      ],
      callout: '存量 2000+ 生态平滑迁移：新老划断——Q2 起新上架即强制，存量给 12 个月宽限期，未补齐声明者自动降级为 L2 需用户确认',
      notes: 'Q2 提前点名三个高风险试点场景（跨应用行程、资产操作、企业文档），与最后拍板页前后呼应。底部明确新老划断规则，打消生态运营和伙伴团队对“一刀切断流”的顾虑。'
    },

    // 18. BP workstreams
    {
      layout: 'table',
      kicker: '04 / 工作流与责任矩阵',
      title: 'BP 工作流：六条主线交付物、责任人与验收一一对应',
      columns: ['工作流', '核心交付物', 'Lead（A）', '协作（R/C）', '季度', '可审计验收标准'],
      colWidths: [1.5, 2.0, 1.3, 1.3, 0.7, 2.2],
      rows: [
        ['资产盘点与标准', '智能体安全基线 v1', '安全架构部', '平台/法务', 'Q1', '存量清单 100% 分级打标'],
        ['身份与委托链', 'AgentID + 委托令牌服务 GA', '身份平台部', '小艺/云', 'Q2', '新上架 100% 受众绑定令牌'],
        ['数据护栏', 'S3/S4 上下文护栏', '数据安全部', 'HPIC/端侧', 'Q2', 'S3/S4 上云拦截率 100%'],
        ['权限与熔断', '统一能力清单 + L1–L4 分级', '系统安全部', '生态运营', 'Q3', '高危能力自动化阻断 100%'],
        ['企业治理', 'MDM 双审批与策略下发', '企业业务部', '安全/合规', 'Q3', '3 家标杆企业客户验收'],
        ['红队与合规', '红队报告 + 外部复测', '安全测评中心', '合规/外部机构', 'Q4', '0 高危未闭环且复测通过']
      ],
      summary: '六条主线与六个 Lead 部门 1:1 绑定，季度复盘直接按右列布尔值/百分比验收打分',
      notes: '六个 Lead 部门与后面资源拆解页完全对齐，验收标准全部写成可审计的硬指标，避免变成研发排期表。'
    },

    // 19. Reconciliation metrics chart
    {
      layout: 'chart',
      kicker: '04 / 对账指标',
      title: '对账指标：五项核心覆盖率一年内补齐',
      chart: {
        type: 'bar',
        title: '现状基线 vs 2027 目标（%）',
        categories: ['高危拦截覆盖', '身份签名覆盖', '委托链审计', 'S3/S4 上云拦截', '风险分级覆盖'],
        series: [
          { name: '现状基线（建议口径）', values: [60, 30, 20, 70, 45] },
          { name: '2027 目标', values: [100, 100, 95, 100, 100] }
        ]
      },
      bullets: [
        '身份签名从 30% 补到 100%，是最陡一跳，依赖 Q2 新上架强制闸门与存量宽限期推进',
        '委托链审计从 20% 到 95%，需先统一 trace 协议与异步审计存储，防止上线后回落',
        'S3/S4 上云拦截与风险分级在 Q3 前完成，Q4 红队验证作为放量前终审'
      ],
      callout: '口径说明：现状基线为建议口径，Q1 资产盘点后校准锁定；目标值均绑定上一页可审计验收标准',
      notes: '这是对账图不是成绩单。领导只需盯两件事：最陡的（身份签名 30%→100%）和最容易回落的（委托链审计 20%→95%）。'
    },

    // 20. Section 05
    {
      layout: 'section',
      number: '05',
      title: '投入、取舍与拍板',
      subtitle: '算清账、守住边界，再把四项决策摆上桌',
      notes: '最后一段不讲技术，先亮出 0.86 亿和 28–36 HC 的拆解账本，再讲不做什么与体验代价，最后请领导拍板。'
    },

    // 21. NEW! Budget & HC Breakdown Chart (P0 must-have!)
    {
      layout: 'chart',
      kicker: '05 / 资源拆解（建议口径）',
      title: '投入拆解：0.86 亿四项预算与六个 Lead 团队分工',
      chart: {
        type: 'bar',
        title: '2027 预算四项拆分（亿元，合计 0.86 亿）',
        categories: ['身份与委托链研发', '数据护栏与HPIC算力', '生态迁移与工具链', '红队与外部认证'],
        series: [
          { name: '2027 预算（亿元）', values: [0.34, 0.24, 0.16, 0.12] }
        ]
      },
      bullets: [
        '身份平台部（8–10 HC）：AgentID、JWS 验签与委托令牌服务 GA（占预算 40%）',
        '数据安全部（6–8 HC）：S3/S4 上下文护栏与 HPIC 机密算力扩容（占 28%）',
        '系统安全部（5–6 HC）：统一能力清单、L1–L4 分级、熔断与生态迁移工具（占 18%）',
        '企业业务部（4–5 HC）+ 架构与测评中心（5–7 HC）：MDM 标杆交付、基线与红队复测（占 14%）'
      ],
      callout: '合计 28–36 HC（六个 Lead 团队）、预算 0.86 亿；均为建议口径，Q1 存量盘点后按实校准锁死',
      notes: '专门把 0.86 亿和 28–36 HC 拆开算账，六个团队与第 18 页 BP 工作流 1:1 对应。大头在身份控制面新建（0.34 亿）和 S3/S4+HPIC 算力护栏（0.24 亿），全部绑定 Q1 盘点校准机制，不做跨年承诺。'
    },

    // 22. Boundaries & trade-offs
    {
      layout: 'two-column',
      kicker: '05 / 边界与代价',
      title: '边界与代价：五条不做，五项要认的成本',
      left: {
        heading: '明确不做（Non-Goals）',
        icon: 'x',
        tone: 'secondary',
        bullets: [
          '模型安全评测：复用现有平台，不重复建设',
          '第三方账号：不接管密码，只做标准委托',
          '跨生态互认：2027 国内尚无对手方，暂不做',
          '设备范围：2027 聚焦手机与平板，车机/穿戴放 2028',
          'C 端双审批：仅限 B 端 MDM，绝不下放消费者'
        ]
      },
      right: {
        heading: '要认的代价（建议口径）',
        icon: 'alert',
        tone: 'accent',
        bullets: [
          '人力：28–36 HC，六个 Lead 团队协同（见上页）',
          '预算：0.86 亿，四项拆分，Q1 盘点后校准',
          '时延：P95 增量 ≤60ms（端侧缓存命中 <15ms）',
          '误拦：≤2%，仅 L3 高危能力触发二次确认',
          '迁移：新老划断，存量伙伴 12 个月补齐声明'
        ]
      },
      takeaway: '守住五条资源边界，换取 2027 年核心委托链按期交付与高价值业务可控放量',
      notes: '左边五条不做是为了守住边界；右边把体验和迁移代价提前讲透，特别是时延、误拦和存量宽限期，避免执行期扯皮。'
    },

    // 23. Decision request
    {
      layout: 'summary',
      kicker: '05 / 决策请求',
      title: '请领导拍板四件事',
      takeaways: [
        '红线政策：资产、证件、未成年人默认阻断自动化',
        '资源包：28–36 HC（六团队）、0.86 亿，Q1 校准',
        '试点范围：跨应用行程、资产操作、企业文档',
        '治理机制：成立智能体安全委员会，双周例会'
      ],
      highlight: {
        title: '一句话总结与业务价值',
        body: '2027 年不是再造一个安全模块，而是把身份、数据、权限绑成一条可审计委托链——让 C 端用户敢授权，让 B 端政企敢采购。',
        bullets: [
          'Q1 立标准，Q2 三大试点见效，Q3 全生态强制，Q4 外部复测背书',
          '守住体验底线：P95 时延增量 ≤60ms，误拦率 ≤2%'
        ]
      },
      notes: '收口四件事，每一件都在前面有完整依据与账本。请领导当场给方向，Q1 即可启动存量资产盘点与基线定稿。'
    },

    // 24. Sources (Cleaned up for readability!)
    {
      layout: 'sources',
      kicker: '附录 / 依据来源',
      title: '主要依据与数据来源',
      sources: [
        { label: '鸿蒙智能安全白皮书（HDC2026）', note: '智能体身份/访问控制、CLI 风险分级、用户级沙箱、Skill 签名扫描、HPIC 三级测评' },
        { label: '端侧 A2A 框架概述 · 华为开发者文档', ref: 'developer.huawei.com/.../agent-overview', note: 'HMAF 端侧延伸、AgentCard/AgentSkill、onAuth/authorize 双向认证（API 24 起）' },
        { label: '小艺开放平台与上架审核规范', ref: 'developer.huawei.com/.../platform-concepts', note: '云 A2A / 端 A2A / Skill 接入规范、隐私权限与 Skill 意图透明审核要求' },
        { label: '设备分类与数据分级访问控制文档', note: 'SL1–SL5 设备安全等级、S1–S4 数据标签与跨设备同步访问控制矩阵' },
        { label: 'HarmonyOS 6 星盾架构 & 小艺 Claw 认证', note: '99% 应用支持安全访问、240 亿次拦截（2025-10）；小艺 Claw 获信通院认证（2026-04）' },
        { label: 'OWASP Top 10 for Agentic Apps 2026', note: 'ASI01–ASI10：身份权限滥用（ASI03）、工具滥用（ASI02）、上下文投毒（ASI06）' },
        { label: 'NIST SP 800-207 / NCCoE 智能体身份文件', note: '零信任 PEP/PDP 分离、Agent 与人类身份区分、委托与运行时授权模型' },
        { label: 'RFC 8693 / 8707 & MCP 2026-07 授权规范', note: '令牌交换 subject/actor 分离、资源指示器与受众绑定（aud）、防混淆代理' },
        { label: 'A2A Protocol v1.0 企业特性规范', note: 'AgentCard JWS 签名与 RFC 8785 规范化，客户端强制至少校验一个有效签名' },
        { label: 'ISO/IEC 42001 / EU AI Act / 国内办法', note: 'AI 管理体系；EU AI Act 2026-08 透明度生效；国内生成合成内容标识办法（2025-09 施行）' }
      ],
      notes: '前 5 项为华为官方公开文档与白皮书口径，后 5 项为国际/国内标准与法规依据。所有基线百分比与资源数字均为建议口径，Q1 盘点校准。'
    }
  ]
};

async function main() {
  const audit = auditDeckSpec(DECK_SPEC);
  console.log('=== AUDIT RESULT ===');
  console.log(JSON.stringify(audit, null, 2));

  const html = renderDeckPreviewHtml(DECK_SPEC);
  const htmlPath = resolve('docs/agent-security-sp-2027-huawei-v2-preview.html');
  await writeFile(htmlPath, html, 'utf-8');
  console.log('Wrote HTML preview:', htmlPath);

  const pptxRes = await buildPresentationBuffer(DECK_SPEC);
  const pptxBuf = Buffer.isBuffer(pptxRes) ? pptxRes : pptxRes.buffer;
  const pptxPath = resolve('docs/agent-security-sp-2027-huawei-v2.pptx');
  await writeFile(pptxPath, pptxBuf);
  console.log('Wrote PPTX:', pptxPath, `(${pptxBuf.length} bytes)`);

  try {
    const layoutCheck = await checkDeckPreviewLayout(html);
    console.log('=== PLAYWRIGHT LAYOUT CHECK ===');
    console.log(JSON.stringify(layoutCheck, null, 2));
  } catch (err) {
    console.log('Playwright layout check skipped/error:', err?.message || err);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
