---
name: 竹简 (Review)
description: 温润纸笺与深竹青构建的安静学习设计系统，服务于多端校内复习、AI 答疑与家庭心愿激励。
colors:
  forest-jade: "#2B6149"
  forest-jade-tint: "#E7F2EC"
  forest-jade-dark: "#52B788"
  poem-teal: "#2E6F5E"
  poem-teal-tint: "#E6F3EE"
  amber-gold: "#C97F22"
  amber-gold-tint: "#FDF2E0"
  amber-gold-dark: "#E8A54B"
  english-ochre: "#B87426"
  english-ochre-tint: "#FAF0E2"
  extra-indigo: "#5D548E"
  extra-indigo-tint: "#EFEDF8"
  forgot-crimson: "#C44D4D"
  forgot-crimson-tint: "#FCEBEB"
  warm-paper: "#F6F3EC"
  pure-surface: "#FFFFFF"
  paper-inset: "#FBF9F5"
  warm-subtle: "#EFECE4"
  ink-primary: "#1C2126"
  ink-secondary: "#5F666E"
  ink-muted: "#8E959E"
  dark-paper: "#14171A"
  dark-surface: "#1E2227"
  dark-inset: "#23282F"
  dark-subtle: "#272C33"
  dark-ink-primary: "#F0EDE6"
  dark-ink-secondary: "#9CA3AC"
  dark-ink-muted: "#6E7580"
typography:
  display:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Noto Sans SC, sans-serif"
    fontSize: "36px"
    fontWeight: 800
    lineHeight: 1.17
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Noto Sans SC, sans-serif"
    fontSize: "19px"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.015em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Noto Sans SC, sans-serif"
    fontSize: "15.5px"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "0em"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Noto Sans SC, sans-serif"
    fontSize: "13.5px"
    fontWeight: 400
    lineHeight: 1.48
    letterSpacing: "0em"
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, PingFang SC, Noto Sans SC, sans-serif"
    fontSize: "12.5px"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "0.01em"
rounded:
  sm: "10px"
  md: "14px"
  lg: "18px"
  xl: "20px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  xxl: "24px"
  xxxl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.forest-jade}"
    textColor: "{colors.pure-surface}"
    rounded: "{rounded.md}"
    height: "46px"
    padding: "0 22px"
  button-secondary:
    backgroundColor: "{colors.warm-subtle}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.md}"
    height: "44px"
    padding: "0 16px"
  card-surface:
    backgroundColor: "{colors.pure-surface}"
    rounded: "{rounded.lg}"
    padding: "18px"
  card-inset:
    backgroundColor: "{colors.paper-inset}"
    rounded: "{rounded.md}"
    padding: "14px"
  floating-nav-pill:
    backgroundColor: "{colors.forest-jade-tint}"
    textColor: "{colors.forest-jade}"
    rounded: "{rounded.pill}"
    height: "46px"
  icon-badge:
    backgroundColor: "{colors.forest-jade-tint}"
    textColor: "{colors.forest-jade}"
    rounded: "{rounded.sm}"
    size: "34px"
---

# Design System: 竹简 (Review)

## Overview

**Creative North Star: "温润纸笺 · 书桌静境 (The Warm Paper Desk)"**

竹简的视觉世界源自安静书桌上的宣纸笔记与竹青印记。界面以低眩光的暖纸底色托住纯白内容层，以深竹青作为唯一核心行动与选中锚点，用克制的琥珀金承载积分与心愿激励。整体节奏沉静、护眼、信息一眼可扫，让中小学生在课后与睡前能迅速进入专注状态。

设计明确拒绝游戏化弹窗、刺眼霓虹色、无意义装饰动画与堆砌式同质白卡片。所有视觉决策都服务于高频学习操作：层级靠明晰的留白、分组节奏与字重对比建立，而非靠厚重边框或夸张投影。

**Key Characteristics:**
- 暖纸画布（Warm Paper）与深竹青（Forest Jade）构成克制的书卷气质，浅深双色模式保持同等低眩光护眼体验。
- 卡片按语义归组而非碎片化平铺；身份标题区可直接落在暖纸画布上，避免满屏同质白盒。
- 底部悬浮导航栏与页面背景通过同色系渐变遮罩（Bottom Scrim）柔和衔接，消除内容滚动穿透与视觉碰撞。
- 触控交互遵循细腻缩放与系统级减动效原则（`TactilePressable` + `ReduceMotion.System`）。

## Colors

以低饱和暖纸中性色为大面积基底，将深竹青保留给核心操作与激活态，琥珀金与学科浅色徽章仅作精准语义点缀。

### Primary
- **深竹青 Forest Jade** (`{colors.forest-jade}` / 深色 `{colors.forest-jade-dark}`): 核心主按钮、复习进度填充、当前选中 Tab 与开关激活态；与竹简 App 图标保持同一品牌色源。
- **浅竹雾 Forest Jade Tint** (`{colors.forest-jade-tint}`): 悬浮导航激活胶囊背景、教材与正面状态（记得）的柔和底色。

### Secondary
- **琥珀金 Amber Gold** (`{colors.amber-gold}` / 深色 `{colors.amber-gold-dark}`): 专用于积分数字、心愿进度与兑换记录等正向激励语义，与学习主操作色清晰区隔。
- **暖杏浅底 Amber Gold Tint** (`{colors.amber-gold-tint}`): 积分与心愿相关图标徽章及待巩固提示底色。

### Tertiary
- **青瓷绿 Poem Teal** (`{colors.poem-teal}` / `{colors.poem-teal-tint}`): 古诗文学科标签及每日目标徽章。
- **赭石金 English Ochre** (`{colors.english-ochre}` / `{colors.english-ochre-tint}`): 英语学科标签与徽章。
- **黛紫 Extra Indigo** (`{colors.extra-indigo}` / `{colors.extra-indigo-tint}`): 课外拓展学科标签。
- **朱砂红 Forgot Crimson** (`{colors.forgot-crimson}` / `{colors.forgot-crimson-tint}`): 仅用于“忘了”评分及破坏性警告。

### Neutral
- **暖纸底 Warm Paper** (`{colors.warm-paper}` / 深色 `{colors.dark-paper}`): 全局页面画布与底部渐变遮罩基色。
- **纯白浮面 Pure Surface** (`{colors.pure-surface}` / 深色 `{colors.dark-surface}`): 分组卡片、闪卡主体与底部抽屉表面。
- **内嵌浅纸 Paper Inset** (`{colors.paper-inset}` / 深色 `{colors.dark-inset}`): 卡片内部的次级分组（如「我的心愿」内嵌块），通过微弱色阶替代嵌套阴影。
- **暖灰微底 Warm Subtle** (`{colors.warm-subtle}` / 深色 `{colors.dark-subtle}`): 次级按钮、图标中性底块、进度条轨道与刷新圆钮。
- **墨色三级文字 Ink Primary / Secondary / Muted**: 主标题、次级说明与弱提示文字，确保在暖纸与纯白表面均满足高可读对比度。

### Named Rules
**The Restrained Jade Rule.** 深竹青只用于每屏最核心的 1–2 个主行动按钮、进度填充及当前导航激活态；次级控件保持暖灰微底，确保品牌色稀缺而有分量。

**The Warm Canvas Continuity Rule.** 悬浮导航与顶部浮栏的背景遮罩必须直接采样当前主题的 `bgPaper` 渐变过渡，禁止使用纯白或纯黑硬切遮挡滚动内容。

## Typography

**Display & Body Font:** 系统原生无衬线字体栈（iOS 为 SF Pro / PingFang SC，Android 为 Roboto / Noto Sans SC），保证中英文混排、拼音声调与数学公式的清晰渲染。

**Character:** 清晰克制、字重阶梯分明；所有积分、卡片数、目标配额与比例均强制开启等宽数字（`tabular-nums`），避免数值刷新时水平跳动。

### Hierarchy
- **Display** (`800`, `36–38px`, `lineHeight 42–44px`, `letterSpacing -0.8px`): 仅用于核心数字指标（当前可用积分、今日复习计数）。
- **Headline** (`700`, `18–20px`, `lineHeight 24–26px`, `letterSpacing -0.3px`): 顶部账号主标识、品牌标题与卡片主标题。
- **Title** (`600–700`, `15.5–16px`, `lineHeight 21–22px`): 分组列表行标题、卡片副标题。
- **Body** (`400–500`, `13.5–15px`, `lineHeight 19–22px`): 辅助说明、列表右侧状态值与空态引导文案。
- **Label** (`600–700`, `10.5–12.5px`, `lineHeight 14–16px`): 悬浮 Tab 标签、小胶囊按钮与弱元信息。

### Named Rules
**The Tabular Numerals Rule.** 凡涉及积分、倒计时、复习张数、进度比（如 `40 张 · 新卡 15`、`33 分`）的数字文本必须启用 `fontVariant: ['tabular-nums']`。

## Layout

遵循三档响应式断点（`mobile/src/theme/tokens.ts`）：
- **Phone** (`width < 680`): 单列垂直流，左右外边距 `16px`，区块间距 `14–16px`，底部悬浮横向胶囊导航（`compact` 模式），滚动容器底部预留 `116px` 安全留白。
- **Pad Portrait** (`680 <= width < 850`): 单列居中（`maxWidth: 1060`），左右外边距 `28–32px`，区块间距 `18–20px`，底部悬浮横向胶囊导航，底部留白 `132px`。
- **Pad Landscape** (`width >= 850 && width > height`): 左侧悬浮纵向胶囊导航栏 + 右侧主内容区，今日仪表盘与教材库自动切换双列布局。

列表分组内部统一采用 `paddingVertical: 4px`、`paddingHorizontal: 16–20px`，行高不低于 `54px`，行间使用左缩进 `46px` 的极细分割线（`StyleSheet.hairlineWidth`），与左侧图标列齐平留白。

## Elevation & Depth

采用「单一层次克制表达」：浅色模式依赖极轻的环境浮影将纯白卡片柔和托起于暖纸画布之上；深色模式关闭投影并改用 `1px` 低对比度细描边维持清晰边界。卡片内部子区块（如心愿区）一律用 `bgInset` 吨位色差区分，绝不叠加嵌套阴影。

### Shadow Vocabulary
- **Card Ambient Light** (`0 5px 14px rgba(27, 34, 38, 0.045)`, `elevation: 2`): 浅色模式下的标准内容卡片与分组列表。
- **Floating Dock Light** (`0 6px 16px rgba(27, 34, 38, 0.085)`, `elevation: 6`): 浅色模式下的悬浮导航胶囊。
- **Floating Dock Dark** (`0 8px 18px rgba(0, 0, 0, 0.34)`): 深色模式下的悬浮导航胶囊。
- **Flashcard Focus** (`0 10px 22px rgba(27, 34, 38, 0.09)`, `elevation: 5`): 专注复习模式的主闪卡容器。

### Named Rules
**The Single Elevation Signal Rule.** 同一容器只用一种层次语言：浅色卡片用轻投影不加黑边，深色卡片用 `1px` 细描边不加弥散阴影，杜绝“边框 + 宽阴影”的幽灵卡片。

## Shapes

- **图标徽章 (`sm`, `10px`)**: `34×34px` 圆角方形容器，统一承载列表项图标，避免圆/方混用。
- **按钮与内嵌面板 (`md`, `12–14px`)**: 主次按钮、输入框与卡片内部次级区块。
- **内容卡片 (`lg`, `18px`)**: 个人页与常规分组卡片容器，圆润但不显臃肿。
- **闪卡与抽屉 (`xl`, `20–26px`)**: 主复习卡片及底部弹出抽屉顶部圆角。
- **悬浮导航与小标签 (`pill`, `999px`)**: 底部胶囊导航、内部滑动激活态胶囊及轻量状态标签。

## Components

### Buttons
- **Shape:** 圆角矩形（`12–14px`），主操作高度 `40–48px`，通过 `TactilePressable` 提供按压缩放反馈。
- **Primary:** 深竹青实心底（`{colors.forest-jade}`）+ 纯白加粗文字，用于「开始复习」「设定心愿」「立即兑换」「保存」。
- **Secondary:** 暖灰微底（`{colors.warm-subtle}`）+ 主墨色文字，用于「取消」「调整心愿」等次级动作。

### Cards / Containers
- **Corner Style:** `18px`（常规卡片）或 `20px`（主闪卡）。
- **Background:** 纯白表面（`{colors.pure-surface}` / 深色 `{colors.dark-surface}`）；卡片内子区域使用 `{colors.paper-inset}`。
- **Shadow Strategy:** 遵循 Single Elevation Signal Rule。
- **Internal Padding:** 手机端 `16–18px`，平板端 `20–22px`。

### Grouped Settings List
- **Row Spec:** 最小高度 `54px`，左侧 `34×34px` 圆角图标徽章 + `15.5px` 半粗体标题，右侧 `13.5px` 弱化状态值 + `16px` 右箭头。
- **Dividers:** `StyleSheet.hairlineWidth` 细线，左侧缩进 `46px` 与标题文字左对齐。

### Navigation (`FloatingNav`)
- **Style:** iOS 使用原生 `BlurView` 叠暖纸半透明层（`rgba(253, 251, 246, 0.84)` / 深色 `rgba(28, 33, 39, 0.86)`）与极细描边；Android 使用同等暖纸不透明磨砂底避免模糊伪影。
- **Active State:** UI 线程驱动的 Reanimated 弹簧滑动胶囊（`{colors.forest-jade-tint}`）+ 深竹青加粗图标与文字。
- **Bottom Scrim:** 横向模式下在非答疑页自动渲染 `bgPaper` 线性渐变托底，确保滚动内容柔和消隐。

## Do's and Don'ts

### Do:
- **Do** 将相关设置项合并进语义分组卡片，并用 `marginLeft: 46` 的左缩进细线分隔。
- **Do** 在空状态中只保留一个明确的主行动按钮，避免标题区与内容区出现重复 CTA。
- **Do** 为所有可滚动页面底部预留足够留白，并在横向悬浮导航下方保持同色 `bgPaper` 渐变遮罩。
- **Do** 为列表中的所有同级入口统一配置 `34×34px` 圆角图标徽章。

### Don't:
- **Don't** 将每个单行入口拆成独立白卡片堆叠（避免同质白枕头墙）。
- **Don't** 在卡片内再嵌套带阴影的卡片；内部次级区域一律使用 `bgInset` 色阶区分。
- **Don't** 在浅色卡片上同时叠加 `1px` 深色边框和宽弥散阴影。
- **Don't** 引入高饱和霓虹色、游戏化红点轰炸或无意义的入场循环动画。
