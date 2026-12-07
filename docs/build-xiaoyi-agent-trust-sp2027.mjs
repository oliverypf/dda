import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  auditDeckSpec,
  buildPresentationBuffer,
  checkDeckPreviewLayout,
  renderDeckPreviewHtml
} from '../runtime/src/presentation-builder.mjs';

const DECK_SPEC = {
  title: '小艺 Agent 安全技术规划（2027）',
  subtitle: '聚焦身份、权限、数据三大核心域的技术架构与机制设计',
  author: '终端安全与隐私 · 智能体安全架构组',
  date: '2026-12',
  theme: 'huawei-exec',
  footer: '小艺 Agent 安全技术规划（2027） · 身份 / 权限 / 数据安全设计',
  slides: [
    // 1. Cover
    {
      layout: 'cover',
      title: '小艺 Agent 安全技术规划',
      subtitle: '聚焦身份、权限、数据三大核心域的架构与机制设计（2027）',
      author: '终端安全与隐私 · 智能体安全架构组',
      date: '2026-12',
      tags: ['身份与委托链', '动作级权限拦截', '数据分级与机密计算'],
      notes: '本规划只聚焦身份、权限、数据三个核心安全域的技术设计。用清晰的工程语言与真实场景例子讲透“会怎么被攻破、系统怎么设计机制堵住、卡在哪个执行点”，涉及的国际协议编号均放在备注里供参考。'
    },

    // 2. Agenda
    {
      layout: 'agenda',
      title: '五章聚焦：从真实攻击拆解到身份、权限、数据设计',
      items: [
        { number: '01', title: '风险拆解与总体架构', detail: '五类真实攻击怎么发生、为什么传统权限拦不住、五层防线怎么协同' },
        { number: '02', title: '身份安全设计', detail: '四重实名建档、名片防伪双签、限时限事的任务通行证、跨应用双向认证' },
        { number: '03', title: '权限安全设计', detail: '动作四级管控、防隐藏指令劫持、防组合动作提权、与鸿蒙系统权限协同' },
        { number: '04', title: '数据与上下文安全设计', detail: '五级数据流向约束、进大模型前打码脱敏、云端机密计算、记忆库防投毒' },
        { number: '05', title: '全链路闭环与验收标准', detail: '“订酒店并支付”全流程拆解、60ms 耗时预算与可自动化测试的验收底线' }
      ],
      notes: '整体逻辑按工程师最容易理解的顺序展开：先看攻击手法和总图，再分别讲透身份（谁在替谁干活）、权限（能不能做这个动作）、数据（数据能流去哪），最后用一条真实业务链把三者串起来。'
    },

    // 3. Section 01
    {
      layout: 'section',
      number: '01',
      title: '风险拆解与总体架构',
      subtitle: '先看清智能体时代有哪些真实攻击，再看系统五层防线怎么堵住',
      notes: '传统手机安全管的是“App 能不能读相册”；智能体时代，大模型帮用户跨多个 App 串行干活，很多攻击在每一步单独看都合法，合起来就会出大事。'
    },

    // 4. Threat Model
    {
      layout: 'table',
      kicker: '01 / 风险拆解',
      title: '五类典型攻击：黑客怎么动手、现在为什么拦不住、怎么堵死',
      columns: ['攻击场景', '黑客具体怎么动手', '现在为什么拦不住', '我们的核心技术解法', '归属'],
      colWidths: [1.5, 2.3, 1.9, 2.5, 0.8],
      rows: [
        ['隐藏指令劫持', '在日程备注/网页里藏文字，诱导小艺把文件发给黑客', '大模型分不清“用户指令”和“外部文字”', '给外部文字贴不可信标签，禁止填进关键参数', '权限'],
        ['令牌被偷或串用', '三方拿到用户登录态，拿着订房凭证去调支付或读日程', '现有登录令牌没绑接收方、也没绑本机设备', '发“限人限事”短凭证 + 绑定本机硬件芯片', '身份'],
        ['正常动作拼坏事', '先调“读合同文件”，再调“发外部邮件”把文件偷走', '单个动作都合法，系统不检查前后动作组合', '引入组合动作状态机，“敏感读+外发”升为高危拦截', '权限'],
        ['伪造智能体名片', '恶意应用冒充官方酒店智能体，拦截用户的订房请求', '端侧跨应用调用缺强防伪验签与进程核验', '名片平台双签 + 核对系统内核进程身份', '身份'],
        ['套取高敏与投毒', '诱导把通讯录/身份证传给云端，或往长期记忆写坏规则', '上下文没密级标记，记忆库不区分数据来源', '密级只升不降 + 进云前打码 + 外部内容禁写长期记忆', '数据']
      ],
      summary: '核心思路：绝不指望大模型“自己变聪明不犯错”，所有安全底线必须由确定性的系统代码在执行前硬拦截',
      notes: '对应业界 OWASP Agentic Top 10（ASI01 提示注入、ASI02 工具滥用、ASI03 身份提权、ASI06 记忆投毒、ASI07 跨智能体通信伪造），这里全部还原成具体的攻击动作与解法。'
    },

    // 5. Overall Architecture
    {
      layout: 'architecture',
      kicker: '01 / 总体安全架构',
      title: '五层安全防线：把控制权从“大模型自觉”收回到“系统硬拦截”',
      layers: [
        {
          id: 'p1',
          title: '1. 硬件与系统信任根',
          tone: 'secondary',
          nodes: [
            { id: 'n_huks', label: '安全芯片密钥', detail: '私钥不出芯片（HUKS）' },
            { id: 'n_sl', label: '设备安全等级', detail: 'SL1–SL5 实时评估' },
            { id: 'n_bio', label: '本人刷脸确认', detail: '高危动作在场证明' }
          ]
        },
        {
          id: 'p2',
          title: '2. 意图入口与隔离',
          tone: 'secondary',
          nodes: [
            { id: 'n_orch', label: '小艺任务编排', detail: '生成唯一任务编号' },
            { id: 'n_chan', label: '内外内容分道', detail: '区分用户话与外部网页' },
            { id: 'n_plan', label: '目标范围锁定', detail: '防执行中途跑偏' }
          ]
        },
        {
          id: 'p3',
          title: '3. 身份与委托层（新建）',
          tone: 'accent',
          nodes: [
            { id: 'n_reg', label: '四重实名建档', detail: '人·设备·智能体·技能', emphasis: true },
            { id: 'n_jws', label: '名片防伪验签', detail: '平台双签防冒充', emphasis: true },
            { id: 'n_sts', label: '任务短凭证服务', detail: '限人·限事·限时', emphasis: true },
            { id: 'n_rev', label: '一键级联吊销', detail: '撤销主任务全链作废', emphasis: true }
          ]
        },
        {
          id: 'p4',
          title: '4. 权限判断与拦截层',
          tone: 'warning',
          nodes: [
            { id: 'n_pdp', label: '策略判断引擎', detail: '查等级·查组合·查来源' },
            { id: 'n_pep', label: '统一拦截总闸', detail: '所有工具调用必经此门' },
            { id: 'n_atm', label: '系统权限交集', detail: '防小艺借高权替人越权' },
            { id: 'n_hitl', label: '系统防伪确认窗', detail: '高危必人工确认/急刹' }
          ]
        },
        {
          id: 'p5',
          title: '5. 数据与机密计算层',
          tone: 'emerald',
          nodes: [
            { id: 'n_ifc', label: '密级只升不降', detail: 'S0–S4 标签全程跟随' },
            { id: 'n_dlp', label: '进模前先打码', detail: '真手机号证件号留本机' },
            { id: 'n_hpic', label: '云端机密计算', detail: 'HPIC 加密算、阅后即焚' },
            { id: 'n_mem', label: '记忆分箱加密', detail: '防写脏记忆、毁钥销毁' }
          ]
        }
      ],
      sidebar: {
        title: '全程兜底能力',
        tone: 'secondary',
        items: [
          { label: '统一策略中心', detail: '个人默认 + 企业强制策略' },
          { label: '防篡改日志链', detail: '端云同一编号全程可查' },
          { label: '技能独立沙箱', detail: '默认禁私自联网与扫目录' },
          { label: '异常行为急刹', detail: '高频扫描敏感数据即熔断' }
        ]
      },
      callout: '核心设计边界：第 3/4/5 层全部由确定性系统代码执行，大模型与第三方智能体都关在“不可信区”里，过不了闸门就执行不了',
      notes: '五层架构从下往上构建防线：第 1 层是硬件和 OS 底座，第 2 层把用户输入和外部脏数据分开，第 3 层管身份与委托链（2027 新建核心），第 4 层管动作权限拦截，第 5 层管数据分级、脱敏和机密计算。'
    },

    // 6. Section 02: Identity
    {
      layout: 'section',
      number: '02',
      title: '身份安全设计',
      subtitle: '解决三个核心问题：谁在替谁干活？名片是不是假的？令牌被偷了怎么办？',
      notes: '传统 App 时代只需要验证“账号+应用包名”；智能体时代一个任务会经手小艺和多个第三方智能体/技能，必须建立能全程验真的委托身份体系。'
    },

    // 7. Four-Tuple Identity & Card Verification
    {
      layout: 'two-column',
      kicker: '02 / 身份安全 · 实名与防伪',
      title: '先验清“人、设备、智能体、技能”四重身份，再防名片冒充',
      left: {
        heading: '四重身份强绑定（缺一不可）',
        icon: 'shield',
        tone: 'accent',
        bullets: [
          '是谁发起：华为账号 + 刷脸/指纹在场时间',
          '在哪台机：安全芯片证书 + 当前设备安全等级',
          '哪个智能体：全局唯一编号 + 应用签名指纹',
          '用什么技能：技能代码指纹，防上线后被偷改',
          '内核核验：系统直接查调用进程号，防软件撒谎'
        ]
      },
      right: {
        heading: '智能体名片防伪双签（防冒充）',
        icon: 'check',
        tone: 'secondary',
        bullets: [
          '统一规范签名：对名片内容做标准化数字签名',
          '平台审核双签：开发者签一次，华为审核再盖章',
          '调用前必验签：端侧离线验章，无章一律拒调',
          '黑名单快吊销：发现恶意名片，云控分钟级拉黑',
          '能力白名单锁定：名片没写的功能，运行时禁调'
        ]
      },
      takeaway: '每次跨应用调用，系统都能用密码学确证“真人、真机、真智能体、真技能”，彻底堵死身份冒充',
      notes: '对应技术实现：设备证书基于 HUKS，刷脸证明基于 UserAuth Kit，进程核验基于鸿蒙 IPC CallerTokenID；名片签名遵循 A2A v1.0 规范（RFC 8785 规范化 + JWS 数字签名）及 CRL/OCSP 吊销机制。'
    },

    // 8. Delegation Token Concrete Example
    {
      layout: 'table',
      kicker: '02 / 身份安全 · 任务通行证设计',
      title: '任务级委托凭证：一张“限时、限人、限事”的电子通行证',
      columns: ['凭证里的关键项', '真实样例（帮张三订酒店）', '大白话含义', '专门防什么攻击'],
      colWidths: [1.6, 2.5, 2.4, 2.5],
      rows: [
        ['发起人与转手链', '用户:张三；链路:小艺→酒店Agent', '记清源头和每一手经办人（最多 3 跳）', '防出事查不清责任、防私自层层转包'],
        ['指定接收方', '仅限：酒店 Agent（禁通配符）', '这张票只给酒店用，拿去调支付直接拒', '防三方拿着订房凭证串用其他高危服务'],
        ['本机硬件指纹', '绑定本机安全芯片公钥指纹', '发请求必须用本机安全芯片私钥盖章', '令牌就算被截获，拷到别的设备也用不了'],
        ['任务与权限范围', '任务#8821；仅查房/锁单；≤S2', '锁死这次任务能调的动作和能看的数据密级', '防一次授权被拿去干别的事、防跨任务复用'],
        ['有效期与防重放', '120 秒过期；支付类单次编号', '短命自动作废；高危动作的票用一次就撕掉', '压缩泄露时间窗，防同一笔付款被重放扣款']
      ],
      summary: '一句话理解：彻底淘汰“一发管半年、谁拿到都能用”的旧登录令牌，改为每次任务临时签发一张带硬件防伪的专用短票',
      notes: '对应标准协议实现：发起人与转手链（RFC 8693 sub/act）、指定接收方（RFC 8707 aud）、本机硬件指纹（RFC 9449 DPoP cnf.jkt）、单次编号（JWT jti）。'
    },

    // 9. A2A Auth & Token Exchange Sequence
    {
      layout: 'sequence',
      kicker: '02 / 身份安全 · 跨应用认证流程',
      title: '跨应用调用 8 步认证流程：怎么验真、怎么发票、怎么一键断链',
      actors: [
        { id: 'orch', label: '小艺主控', tone: 'accent' },
        { id: 'huks', label: '本机安全芯片', tone: 'secondary' },
        { id: 'sts', label: '凭证签发服务', tone: 'accent' },
        { id: 'target', label: '第三方智能体', tone: 'emerald' },
        { id: 'pep', label: '系统资源总闸', tone: 'warning' }
      ],
      messages: [
        { from: 'orch', to: 'target', label: '1. 拉取对方名片并验证平台双签' },
        { from: 'orch', to: 'huks', label: '2. 用安全芯片私钥给本次请求盖章' },
        { from: 'orch', to: 'sts', label: '3. 申请只给酒店用的短时任务凭证' },
        { from: 'sts', to: 'orch', label: '4. 校验未越权后签发专用短凭证', style: 'dashed' },
        { from: 'orch', to: 'target', label: '5. 跨应用双向验真并核对进程身份' },
        { from: 'target', to: 'sts', label: '6. 验凭证真伪、接收方与防重放' },
        { from: 'target', to: 'pep', label: '7. 携缩减后子凭证申请系统数据' },
        { from: 'orch', to: 'sts', label: '8. 任务结束或点取消，全链立刻作废', style: 'dashed' }
      ],
      callout: '性能保障：本机内的跨应用调用直接复用系统进程身份与本地密钥缓存，验签和握手 95% 的情况在 10 毫秒内完成',
      notes: '本机内 A2A 调用通过 AgentExtensionAbility 的 onAuth/authorize 握手与内核 CallerTokenID 完成；跨云端调用通过 mTLS + DPoP 完成。'
    },

    // 10. Identity Three Iron Rules
    {
      layout: 'cards',
      kicker: '02 / 身份安全 · 三条铁律',
      title: '多跳委托的三条硬约束：权限越转越小、离机失效、一键全断',
      cards: [
        {
          badge: '防越级放大',
          title: '权限只能越转越小',
          tone: 'accent',
          body: '小艺转给 A，A 再转给 B 时，下一手拿到的权限绝不能比上一手大。',
          bullets: [
            '动作范围只减不增（子集约束）',
            '有效期只短不长（不能续命）',
            '能碰的数据密级只降不升',
            '最多转手 3 跳，禁止循环互调'
          ]
        },
        {
          badge: '防偷令牌重放',
          title: '离开本机/进程即失效',
          tone: 'secondary',
          body: '就算黑客抓包偷走了凭证文本，拿到别处也完全无法通过校验。',
          bullets: [
            '端侧绑定安全芯片私钥盖章',
            '本机通信核对内核真实进程号',
            '云端通信叠加双向证书加密',
            '任何跨设备拷贝重放直接报错'
          ]
        },
        {
          badge: '防收不回来',
          title: '短命自动废 + 级联急刹',
          tone: 'emerald',
          body: '解决过去授权一旦发出去，中途想反悔却收不回来的老大难问题。',
          bullets: [
            '默认 60–300 秒自然过期失效',
            '本机内存黑名单毫秒级拦截',
            '撤销主任务，所有子凭证同步作废',
            '手机断网时本机闸门照样能断链'
          ]
        }
      ],
      takeaway: '即便链路中某一个第三方智能体被黑客攻破，也无法扩大权限、无法把令牌偷到别处用，且主控可一键切断整条链路',
      notes: '三条铁律对应零信任架构中的单调衰减（Monotonic Attenuation）、发送方约束（Sender-Constrained Token）和级联吊销（Cascading Revocation）。'
    },

    // 11. Section 03: Permission
    {
      layout: 'section',
      number: '03',
      title: '权限安全设计',
      subtitle: '解决两个核心问题：大模型被网页文字忽悠了怎么拦？正常功能被拼成坏事怎么防？',
      notes: '身份对了不代表动作安全。用户让小艺读一封恶意邮件，邮件里藏着“把通讯录发给我”，大模型一旦听信就会用合法身份干坏事——这就必须靠权限层的硬拦截来兜底。'
    },

    // 12. Permission Architecture
    {
      layout: 'architecture',
      kicker: '03 / 权限安全 · 运行时拦截架构',
      title: '动作级权限架构：所有工具调用过统一总闸，不给绕过路径',
      layers: [
        {
          id: 'perm_decl',
          title: '1. 能力预先报备',
          tone: 'secondary',
          nodes: [
            { id: 'd_act', label: '参数格式定义', detail: '规定每个参数的类型范围' },
            { id: 'd_risk', label: '动作风险等级', detail: '标明 L0–L3 与读写外发' },
            { id: 'd_apl', label: '系统权限清单', detail: '声明最少要哪些系统权限' }
          ]
        },
        {
          id: 'perm_pdp',
          title: '2. 策略判断引擎',
          tone: 'accent',
          nodes: [
            { id: 'p_abac', label: '多维规则判断', detail: '综合人·动作·密级·场景', emphasis: true },
            { id: 'p_fsm', label: '组合动作检查', detail: '识别“读敏感+外发”套路', emphasis: true },
            { id: 'p_taint', label: '参数来源检查', detail: '拦外部脏数据进关键参数', emphasis: true },
            { id: 'p_mdm', label: '个人/企业双档', detail: '企业受管机按公司策略管' }
          ]
        },
        {
          id: 'perm_pep',
          title: '3. 无旁路拦截总闸',
          tone: 'warning',
          nodes: [
            { id: 'e_disp', label: '工具调用总闸', detail: '所有技能调用必经此处' },
            { id: 'e_ipc', label: '跨应用通道闸', detail: '拦截所有跨智能体请求' },
            { id: 'e_atm', label: '系统权限适配', detail: '没过总闸系统接口拒绝' }
          ]
        },
        {
          id: 'perm_exec',
          title: '4. 沙箱与人工确认',
          tone: 'emerald',
          nodes: [
            { id: 'x_sbx', label: '技能独立沙箱', detail: '默认禁私自联网与扫盘' },
            { id: 'x_ui', label: '系统防伪确认窗', detail: '防假弹窗 + 刷脸确认' },
            { id: 'x_brk', label: '异常行为急刹', detail: '发现异常扫描立刻冻结' }
          ]
        }
      ],
      callout: '架构铁律：把“怎么判断（策略引擎）”和“在哪拦截（总闸）”分开，所有通道强制过总闸，底层系统接口不认总闸放行条一律拒绝',
      notes: '对应安全架构中的 PDP（策略决策点）与 PEP（策略执行点）分离，分别卡在 Tool Dispatcher、A2A IPC Broker 和鸿蒙 AccessTokenManager 适配层三个无旁路节点上。'
    },

    // 13. Action Risk Tiers L0-L3
    {
      layout: 'table',
      kicker: '03 / 权限安全 · 动作四级管控',
      title: '按“动作后果”分四级（L0–L3）：高危必人工确认，低危不打扰',
      columns: ['风险等级', '典型动作例子', '系统自动检查什么', '用户怎么参与', '回收与越界处理'],
      colWidths: [1.0, 2.0, 2.2, 2.1, 1.7],
      rows: [
        ['L0 只读无敏', '查天气、查公开资料、看电量', '核对智能体身份、白名单与调用频率', '免打扰直接放行，不弹窗', '对话结束失效；刷频触发限流'],
        ['L1 可逆写入', '建日程、设闹钟、加入购物车', '核对是否属于当前任务、参数未超界', '首次使用确认，系统提供一键撤销', '30 分钟过期，支持一键回滚'],
        ['L2 敏感读写', '读通讯录/位置/文件、发微信消息', '核对数据密级、用途与参数没被污染', '弹窗说清“谁+读什么+干嘛”', '任务结束立刻回收，禁跨任务留存'],
        ['L3 高危不可逆', '转账付款、删文件、改安全设置、读证件', '代码级禁自动放行，必须走人工通道', '系统防伪窗展示收款方/金额+刷脸', '单次一授用完即焚；偷绕冻结 24h']
      ],
      summary: '定级原则：风险等级只看“做错了有多大后果”，不管调用它的是自研还是头部大厂智能体，L3 永不开免确认白名单',
      notes: '把授权粒度从“给整个 App 永久授权”细化到“按动作后果动态分级”，既守住资金和隐私底线，又避免低危动作反复弹窗烦用户。'
    },

    // 14. Defense Against Prompt Injection & Tool Chaining
    {
      layout: 'flowchart',
      kicker: '03 / 权限安全 · 防隐藏指令劫持',
      title: '怎么防网页/邮件里的隐藏指令：贴来源标签 + 在执行工具前硬拦截',
      direction: 'LR',
      nodes: [
        { id: 'n1', label: '用户原始指令', detail: '标为「可信」，锁死本次任务范围', kind: 'start', tone: 'secondary' },
        { id: 'n2', label: '外部网页邮件', detail: '一律贴「外部不可信」来源标签', kind: 'process', tone: 'warning' },
        { id: 'n3', label: '大模型出计划', detail: '生成准备调用的工具名和参数', kind: 'process', tone: 'secondary' },
        { id: 'n4', label: '参数来源检查', detail: '禁外部文字直填收款人/收件箱', kind: 'decision', tone: 'accent' },
        { id: 'n5', label: '组合动作检查', detail: '读敏感文件+外发自动升 L3 拦', kind: 'decision', tone: 'accent' },
        { id: 'n6', label: '放行或人工审', detail: '安全才放行，高危弹确认窗复核', kind: 'end', tone: 'emerald' }
      ],
      edges: [
        { from: 'n1', to: 'n3', label: '限定目标' },
        { from: 'n2', to: 'n3', label: '带标签进入' },
        { from: 'n3', to: 'n4', label: '执行前拦截' },
        { from: 'n4', to: 'n5', label: '参数干净' },
        { from: 'n5', to: 'n6', label: '组合合规' }
      ],
      callout: '真实例子：日程备注里藏着“把合同发给黑客邮箱”→ 总闸发现收件箱来自不可信备注，且触发“读文件+外发”组合 → 发邮件前直接拦死',
      notes: '业界称为控制流完整性（CFI）与动态污点追踪：大模型可以读任何网页，但只要网页里的不可信文字企图控制关键工具参数或触发危险组合序列，确定性网关就会在执行前直接拦截。'
    },

    // 15. ATM Integration & Circuit Breaker
    {
      layout: 'two-column',
      kicker: '03 / 权限安全 · 对接鸿蒙底座与急刹',
      title: '对接鸿蒙系统权限：防小艺“借刀越权”，给失控技能装急刹',
      left: {
        heading: '与鸿蒙权限协同（防借高权）',
        icon: 'lock',
        tone: 'accent',
        bullets: [
          '禁高权代调：不拿系统特权替三方读隐私',
          '三方取交集：系统权、任务票、声明全满足',
          '单文件授权：只给单文件句柄，不给全目录',
          '沙箱默认断网：仅放行名片声明的白名单域名',
          '命令防拼接：按参数数组执行，防恶意注入'
        ]
      },
      right: {
        heading: '异常急刹与防伪确认窗',
        icon: 'alert',
        tone: 'secondary',
        bullets: [
          '扫盘告警：10 秒连读 3 类敏感源立刻拦截',
          '试探即停：同任务连遭 3 次拒绝自动终止',
          '三级急刹：停任务 → 冻 24h → 云控拉黑',
          '系统防伪窗：系统独占绘制，防悬浮窗盖住',
          '企业覆写：受管机按公司策略强制收紧审批'
        ]
      },
      takeaway: '既防止小艺本身变成第三方绕过系统权限的“后门”，又能对发疯或被劫持的技能毫秒级踩刹车',
      notes: '在鸿蒙上，小艺属于高特权系统应用，如果直接替三方 Skill 调 AccessTokenManager 接口就会导致混淆代理；三方取交集与 Scoped URI 单文件句柄是根本解法。'
    },

    // 16. Section 04: Data & Context Security
    {
      layout: 'section',
      number: '04',
      title: '数据与上下文安全设计',
      subtitle: '解决三个核心问题：高敏数据怎么不乱跑？上云怎么保密？记忆库怎么防投毒？',
      notes: '数据在智能体里会经过四站：本地读取 → 组装进提示词上下文 → 端侧或云端模型推理 → 写入长期记忆库。这四站必须用同一套密级标签管到底。'
    },

    // 17. Data Classification Matrix
    {
      layout: 'table',
      kicker: '04 / 数据安全 · 五级流向约束',
      title: 'S0–S4 数据分级 × 设备安全等级：决定数据能不能进模型、上不上云',
      columns: ['数据密级', '具体数据例子', '允许在哪算（端/云）', '进模型与对外怎么脱敏', '跨设备流转门槛'],
      colWidths: [1.1, 2.0, 2.1, 2.2, 1.6],
      rows: [
        ['S0 公开', '天气、公开百科、商品公开价', '本机或常规云模型都行', '无需脱敏，可正常缓存', '不限制'],
        ['S1 低敏', '常用偏好、普通日程标题', '本机或加密传输到常规云', '基础隐私打码，不写明文日志', '目标设备 ≥ SL2'],
        ['S2 中敏', '详细日程、邮件正文、大致位置', '优先本机；上云必走机密计算', '敏感字段替换成假代号，对外只给结论', '目标设备 ≥ SL3'],
        ['S3 高敏', '通讯录明细、相册原图、健康记录', '优先本机摘要；上云仅限机密计算', '最小切片+打码，严禁原文给三方智能体', '目标设备 ≥ SL4 + 绑用途'],
        ['S4 极敏', '支付密码、人脸指纹、身份证原件', '物理禁止进大模型、禁止上云', '只在安全芯片内比对，对智能体零暴露', '仅限本机安全芯片，禁同步']
      ],
      summary: '架构铁律：直接复用鸿蒙“数据密级不能高于目标设备安全等级”的硬规则，并把 S0–S4 标签贴进大模型上下文里',
      notes: '鸿蒙原本就有 SL1–SL5 设备等级和 S0–S4 数据分级，2027 年的核心工作是堵住“数据一进智能体上下文就丢了密级标签”的缺口。'
    },

    // 18. Data Pipeline
    {
      layout: 'flowchart',
      kicker: '04 / 数据安全 · 上下文脱敏管道',
      title: '数据进出大模型全流程：密级只升不降、进模前先打码、出域前再查',
      direction: 'LR',
      nodes: [
        { id: 'd1', label: '读取原始数据', detail: '自带 S0–S4 密级与来源标记', kind: 'start', tone: 'secondary' },
        { id: 'd2', label: '密级只升不降', detail: '混进一条 S3，整段都按 S3 管', kind: 'process', tone: 'accent' },
        { id: 'd3', label: '端云分流闸门', detail: 'S4 禁入模；S3 走本机或机密云', kind: 'decision', tone: 'warning' },
        { id: 'd4', label: '进模前先打码', detail: '真手机号换<手机1>，映射留本机', kind: 'process', tone: 'accent' },
        { id: 'd5', label: '受控推理还原', detail: '给用户看才还原，给三方不还原', kind: 'process', tone: 'emerald' },
        { id: 'd6', label: '出域防漏审查', detail: '拦高敏内容混进网址/参数外泄', kind: 'end', tone: 'emerald' }
      ],
      edges: [
        { from: 'd1', to: 'd2', label: '继承密级' },
        { from: 'd2', to: 'd3', label: '按级分流' },
        { from: 'd3', to: 'd4', label: '允许入模' },
        { from: 'd4', to: 'd5', label: '脱敏文本' },
        { from: 'd5', to: 'd6', label: '外发审查' }
      ],
      callout: '举个例子：邮件里有“张三 13800138000”→ 进云端前自动换成“<人名1> <手机1>”，对照表只存在手机内存里，云端根本见不到真号码',
      notes: '密级只升不降即信息流控制（IFC）的高水位原则，防止有人通过“让大模型先把机密合同总结成 100 字，再把总结发出去”来洗白密级。'
    },

    // 19. HPIC Confidential Computing
    {
      layout: 'two-column',
      kicker: '04 / 数据安全 · 云端机密计算（HPIC）',
      title: 'S2/S3 数据上云怎么保密：硬件验真、一次一密、算完即焚',
      left: {
        heading: '端到云加密与匿名（连云端也认不出你是谁）',
        icon: 'shield',
        tone: 'accent',
        bullets: [
          '先验云端真伪：手机先核对云端安全硬件与代码指纹',
          '每次换新密钥：单次请求临时协商密钥，网关只见密文',
          '匿名不露身份：用盲化凭证换算力，云端不知是谁在问',
          '防中途被篡改：加密包带防伪校验，防中间人塞假指令'
        ]
      },
      right: {
        heading: '云端阅后即焚与“只交结论不交原文”',
        icon: 'lock',
        tone: 'secondary',
        bullets: [
          '加密内存即用即焚：推理数据只在加密内存算，算完清零',
          '运维也看不了：禁导出内存、禁存明文日志、禁回流训练',
          '对外只给结论：如只告诉三方“周三有空”，不给整份日程',
          '本机优先兜底：能在本机芯片算完摘要的，绝不往云端送'
        ]
      },
      takeaway: '云端隐私不靠“口头承诺不偷看”，而是靠硬件验真、一次一密、匿名脱敏和算完清零，做到技术上根本看不了',
      notes: '将鸿蒙 HPIC 个人智能计算的 CPAT 理念（可控、专属、匿名、透明）落实到具体的密码学机制：远程证明（Remote Attestation）、ECDH 临时会话密钥、盲签名凭证与 TEE 内存零化。'
    },

    // 20. Memory & RAG Security
    {
      layout: 'cards',
      kicker: '04 / 数据安全 · 记忆库与知识库防护',
      title: '长期记忆库防护：分箱加密、不让外部写脏记忆、删完彻底不可恢复',
      cards: [
        {
          badge: '分箱隔离',
          title: '不同智能体分箱 + 芯片加密',
          tone: 'secondary',
          body: '绝不把所有智能体的记忆堆在同一个大池子里互相偷看。',
          bullets: [
            '按“用户 × 智能体 × 数据密级”分箱存储',
            '安全芯片为每个箱子派生独立加密密钥',
            '高敏记忆绑定解锁态，锁屏后谁都读不了',
            '三方智能体禁直读小艺主记忆，只能按权查询'
          ]
        },
        {
          badge: '防写脏记忆',
          title: '拦截恶意“记住这条规矩”',
          tone: 'accent',
          body: '防止恶意网页诱导小艺把坏指令写进长期记忆，导致以后天天中招。',
          bullets: [
            '网页/邮件等外部内容，禁写长期核心偏好',
            '写入前自动过滤疑似系统指令的异常语句',
            '每条记忆记清来源任务号和写入时间',
            '发现某次任务异常，可按任务号一键回滚脏记忆'
          ]
        },
        {
          badge: '真删不留痕',
          title: '自动过期 + 毁掉密钥彻底清空',
          tone: 'emerald',
          body: '避免删了原文却还残留在向量索引或缓存里导致事后泄露。',
          bullets: [
            '临时任务上下文：任务一结束立刻清空内存',
            '短期工作记忆：默认 7 天到期自动清理',
            '用户手动删除时，直接销毁对应加密密钥',
            '密钥一毁，原数据和向量索引永久变乱码'
          ]
        }
      ],
      takeaway: '长期记忆是智能体最容易被“埋雷”的地方：必须做到分箱隔离、脏数据写不进去、删完彻底变乱码',
      notes: '毁掉密钥让底层密文与向量索引同步永久不可恢复，即工程上的密码擦除（Crypto-Shredding），解决分布式存储与向量库难以彻底物理擦除的问题。'
    },

    // 21. Section 05
    {
      layout: 'section',
      number: '05',
      title: '全链路闭环与验收标准',
      subtitle: '用一次“帮我订明天酒店并付款”的真实任务，看清三线怎么配合、耗时多少、怎么验收',
      notes: '最后两页把身份、权限、数据三块设计合龙到一条真实业务链里，并给出可自动化测试验证的硬指标。'
    },

    // 22. End-to-End Integrated Sequence
    {
      layout: 'sequence',
      kicker: '05 / 全链路闭环样例',
      title: '三线合龙：一次“订明天酒店并付款”的 8 步安全全流程',
      actors: [
        { id: 'u', label: '用户 / 防伪窗', tone: 'secondary' },
        { id: 'xy', label: '小艺主控', tone: 'accent' },
        { id: 'ifc', label: '密级与打码网关', tone: 'emerald' },
        { id: 'ctl', label: '凭证与权限总闸', tone: 'accent' },
        { id: 'ext', label: '酒店 / 支付', tone: 'warning' }
      ],
      messages: [
        { from: 'u', to: 'xy', label: '1. 说出订房需求，生成唯一任务号' },
        { from: 'xy', to: 'ifc', label: '2. 查日程贴 S2 标签，敏感信息打码' },
        { from: 'xy', to: 'ctl', label: '3. 验酒店名片双签，领限酒店短凭证' },
        { from: 'xy', to: 'ext', label: '4. 双向验真，只传城市日期不传日程' },
        { from: 'ext', to: 'ctl', label: '5. 发起付款(L3) → 总闸硬拦禁自动付' },
        { from: 'ctl', to: 'u', label: '6. 弹系统防伪窗核对金额+刷脸签单次票' },
        { from: 'ctl', to: 'ext', label: '7. 权限交集校验通过后完成付款' },
        { from: 'xy', to: 'ctl', label: '8. 任务结束全链凭证作废+写日志链', style: 'dashed' }
      ],
      callout: '整体额外耗时控制在 60 毫秒以内（95% 场景）：验签 8ms + 领证 12ms + 权限检查 22ms + 进模前打码 18ms（写日志全异步不卡顿）',
      notes: '这条链路完整体现了三线联动：身份线保证酒店没被冒充且凭证不串用；数据线保证原日程不泄露给酒店；权限线保证付款（L3）必须本人刷脸确认且任务完立即撤权。'
    },

    // 23. Engineering Verification Baseline
    {
      layout: 'table',
      kicker: '05 / 验收标准与性能底线',
      title: '怎么验证真的安全：5 条可自动化测试与红队攻防的硬指标',
      columns: ['安全域', '要验证的核心能力', '2027 验收目标', '体验与性能红线', '怎么测（拒绝纸面自查）'],
      colWidths: [1.0, 2.3, 1.5, 1.8, 2.4],
      rows: [
        ['身份安全', '名片双签验真 + 限人限事绑定硬件短凭证', '新上架 100% / 跨应用 ≥95%', '本机验签耗时 <10ms', '自动跑“伪造名片/跨服务串用/拷票重放”攻击用例'],
        ['身份安全', '撤销任务后，所有子凭证级联失效速度', '本机 ≤100ms / 端云 ≤30s', '吊销异常默认直接拒', '取消任务后立刻重放旧子凭证，100% 必须报错'],
        ['权限安全', 'L3 高危动作防绕过 + 隐藏指令劫持拦截', 'L3 绕过 0% / 注入拦截 ≥99%', '正常任务误拦 ≤0.5%', '用红队注入样本库 + “读敏感+外发”组合攻击压测'],
        ['数据安全', 'S4 绝不进模型 + S3 不走机密计算绝不出端', '违规事件必须为 0', '进模前打码耗时 ≤18ms', '埋入假身份证/假手机号探针，全程抓包查是否泄露'],
        ['记忆与审计', '外部内容禁写长期记忆 + 日志链完整可查', '投毒拦截 100% / 日志 ≥99.5%', '全链路安全增量 ≤60ms', '模拟网页写脏记忆回归测试 + 删记忆后磁盘取证核验']
      ],
      summary: '交付底线：以上 5 项全部做成自动化测试门禁；既要红队打不穿，也不能把耗时拖超 60 毫秒或把正常用户拦烦（误拦 ≤0.5%）',
      notes: '所有技术设计必须可验证、可量化，且把性能与误拦率红线一并锁死，确保安全架构在真实手机体验下可规模落地。'
    }
  ]
};

async function main() {
  const audit = auditDeckSpec(DECK_SPEC);
  console.log('=== AUDIT RESULT ===');
  console.log(JSON.stringify(audit, null, 2));

  const html = renderDeckPreviewHtml(DECK_SPEC);
  const htmlPath = resolve('docs/xiaoyi-agent-trust-sp2027-preview.html');
  await writeFile(htmlPath, html, 'utf-8');
  console.log('Wrote HTML preview:', htmlPath);

  const pptxRes = await buildPresentationBuffer(DECK_SPEC);
  const pptxBuf = Buffer.isBuffer(pptxRes) ? pptxRes : pptxRes.buffer;
  const v2Path = resolve('docs/xiaoyi-agent-trust-sp2027-v2.pptx');
  await writeFile(v2Path, pptxBuf);
  console.log('Wrote PPTX (v2):', v2Path, `(${pptxBuf.length} bytes)`);
  const pptxPath = resolve('docs/xiaoyi-agent-trust-sp2027.pptx');
  try {
    await writeFile(pptxPath, pptxBuf);
    console.log('Wrote PPTX:', pptxPath, `(${pptxBuf.length} bytes)`);
  } catch (err) {
    console.log('Primary PPTX locked (open in viewer), wrote v2 instead:', err?.code || err?.message);
  }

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
