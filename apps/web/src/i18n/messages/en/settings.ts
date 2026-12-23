export const enSettings: Record<string, string> = {
  设置: 'Settings',
  管理个人偏好与实例级共享配置: 'Manage personal preferences and instance-shared configuration',
  个人设置: 'Personal',
  实例配置: 'Instance',
  外观: 'Appearance',
  '选择界面主题与显示偏好，切换后立即生效。':
    'Choose the interface theme and display preferences; changes apply immediately.',
  浏览器本地: 'Browser local',
  界面语言: 'Interface language',
  '设置你个人看到的界面语言，仅影响当前账号，不会改写项目数据。':
    'Set the interface language you see. This only affects your account and does not modify project data.',
  个人偏好: 'Personal preference',
  '语言 多语言 english 中文 language locale i18n':
    'language locale i18n english chinese 中文 多语言',
  'SSH 密钥': 'SSH keys',
  '管理当前账号专属的 Git SSH 密钥对，用于拉取私有仓库代码。':
    'Manage Git SSH key pairs for the current account to clone private repositories.',
  个人专属: 'Personal',
  'git ssh key 公钥 私钥 密钥 deploy keys 仓库':
    'git ssh key public private deploy keys repository 公钥 私钥 密钥 仓库',
  模型配置: 'Model configuration',
  '配置实例共享的 AI 模型服务（BYOK），供项目按需关联使用。':
    'Configure instance-shared AI model services (BYOK) for projects to use.',
  实例级共享: 'Instance shared',
  'ai 模型 provider api key openai anthropic deepseek qwen 大模型 byok':
    'ai model provider api key openai anthropic deepseek qwen byok 模型',
  网络代理: 'Network proxy',
  '配置实例级 HTTP / SOCKS5 代理，用于访问内网或受限网络中的 Git 仓库。':
    'Configure an instance-level HTTP / SOCKS5 proxy to access Git repositories on private or restricted networks.',
  '网络 代理 proxy http https socks5 git 内网 vpn 仓库 隧道':
    'network proxy http https socks5 git vpn repository tunnel 内网 代理 仓库 隧道',
  界面主题: 'Interface theme',
  '选择适合当前环境的配色方案，主题会立即应用到整个控制台。':
    'Choose a color scheme that fits your environment; it applies to the whole console immediately.',
  '当前：{theme}': 'Current: {theme}',
  浅色模式: 'Light',
  '明亮清爽，适合白天与文档阅读': 'Bright and clean, ideal for daytime and document reading',
  暖纸: 'Warm Paper',
  '羊皮纸暖色底，柔和不刺眼，适合长时间阅读':
    'Warm parchment background, easy on the eyes for long reading sessions',
  深色模式: 'Dark',
  '简约中性，标准蓝配色，久看不累':
    'Minimal neutral gray with standard blue, comfortable for long use',
  星云深色: 'Nebula Dark',
  '深空底色搭配蓝紫光影，层次更丰富':
    'Deep space background with blue-violet glow and richer depth',
  '主题偏好保存在当前浏览器中；页面左下角可快速切换浅色与深色模式，暖纸与星云深色可在此处选择。':
    'Theme preferences are saved in this browser. Use the moon icon at the bottom-left to toggle light/dark quickly; Warm Paper and Nebula Dark can be selected here.',
  显示语言: 'Display language',
  '选择你个人看到的界面语言。该设置仅对你的账号生效，不会影响其他成员，也不会改写项目已有数据。':
    'Choose the interface language you see. This setting only affects your account, does not affect other members, and does not modify existing project data.',
  界面语言已切换: 'Interface language updated',
  '未设置过个人语言时，会自动匹配浏览器语言；匹配不到时跟随实例默认语言（当前：{locale}）。':
    'If no personal language has been set, the browser language is matched automatically; otherwise the instance default language is used (current: {locale}).',
  'AI 生成内容的语言由项目概览中的「内容语言」决定，与界面语言相互独立。':
    'The language of AI-generated content is determined by the project content language in the project overview, independent of the interface language.',
  搜索设置项: 'Search settings',
  设置分类: 'Settings categories',
  '未找到「{keyword}」相关设置': 'No settings matching "{keyword}"',
  清空搜索: 'Clear search',
  '密钥与凭证均加密存储，仅在授权范围内使用':
    'Secrets and credentials are stored encrypted and only used within authorized scope',
  模型配置已更新: 'Model configuration updated',
  模型配置已创建: 'Model configuration created',
  模型配置已删除: 'Model configuration deleted',
  '模型配置为实例级共享配置（仅支持 API 模型 / BYOK）':
    'Model configurations are instance-shared (API models / BYOK only)',
  '在此配置实例共享的模型服务；项目在「概览 → 关联模型」中选择要使用的模型（未关联时 AI 功能自动回退到确定性 fixture / 规则层）。标记为默认的模型会作为项目关联时的推荐项。':
    'Configure instance-shared model services here. Projects choose the model to use in "Overview → Linked model" (when none is linked, AI features fall back to the deterministic fixture / rule layer). Models marked as default are recommended when linking a project.',
  新建模型配置: 'New model configuration',
  '仅实例管理员可新增 / 修改 / 删除模型配置':
    'Only instance admins can create, edit or delete model configurations',
  模型: 'Model',
  '确定删除该模型配置？关联该模型的项目将回退到默认模型':
    'Delete this model configuration? Projects linked to it will fall back to the default model.',
  编辑模型配置: 'Edit model configuration',
  配置名称: 'Configuration name',
  请输入配置名称: 'Please enter a configuration name',
  '例如：DeepSeek 生产生成模型': 'For example: DeepSeek production generation model',
  '快速填充：': 'Quick fill:',
  通义千问: 'Qwen',
  其他: 'Other',
  '请输入 Base URL': 'Please enter the Base URL',
  'URL 格式不正确': 'Invalid URL format',
  '例如：https://api.openai.com/v1': 'For example: https://api.openai.com/v1',
  模型名称: 'Model name',
  请输入模型名称: 'Please enter the model name',
  '例如：gpt-4.1 / claude-sonnet-4-5': 'For example: gpt-4.1 / claude-sonnet-4-5',
  'API Key（留空则不修改）': 'API Key (leave empty to keep unchanged)',
  '请输入 API Key': 'Please enter the API Key',
  '仅加密存储，界面脱敏显示': 'Stored encrypted and masked in the UI',
  设为默认: 'Set as default',
  尚未配置: 'Not configured',
  '网络代理配置已保存，将在下次扫描 Git 仓库或变更检测时生效':
    'Network proxy settings saved; they take effect on the next Git repository scan or change detection.',
  请先填写代理主机地址: 'Please enter the proxy host first',
  请先填写代理端口: 'Please enter the proxy port first',
  '让 TestMind 服务端通过代理访问内网 Git 仓库':
    'Let the TestMind server reach private Git repositories through a proxy',
  '配置后，扫描 Git 仓库与变更检测会在克隆、拉取代码时自动使用该代理。同时支持 HTTPS 仓库代理与 SSH 仓库隧道，并在每次操作结束后自动清理临时连接。':
    'Once configured, Git repository scans and change detection automatically use this proxy when cloning or pulling code. It supports HTTPS repository proxying and SSH repository tunnels, and cleans up temporary connections after each operation.',
  获取网络代理配置失败: 'Failed to load network proxy settings',
  请稍后重试: 'Please try again later',
  重新获取: 'Reload',
  代理连接: 'Proxy connection',
  已启用: 'Enabled',
  未启用: 'Disabled',
  '代理配置保存在实例级设置中，对所有项目生效；修改后需要重新扫描 Git 仓库。':
    'The proxy configuration is saved in instance settings and applies to all projects. Rescan Git repositories after changing it.',
  '最近更新：{time}': 'Last updated: {time}',
  '仅实例管理员可以修改网络代理配置，当前为只读视图。':
    'Only instance admins can modify network proxy settings; this view is read-only.',
  启用网络代理: 'Enable network proxy',
  '关闭后，Git 操作将直接使用服务端网络，不经过代理。':
    'When disabled, Git operations use the server network directly without a proxy.',
  开: 'On',
  关: 'Off',
  代理协议: 'Proxy protocol',
  'HTTP 代理支持 HTTPS 仓库与 SSH 隧道；SOCKS5 适合通用内网代理。':
    'HTTP proxy supports HTTPS repositories and SSH tunnels; SOCKS5 suits general internal proxies.',
  'HTTP 代理': 'HTTP proxy',
  'SOCKS5 代理': 'SOCKS5 proxy',
  代理主机: 'Proxy host',
  启用代理时必须填写代理主机地址: 'A proxy host is required when the proxy is enabled',
  '只填写主机名或 IP，不要包含协议前缀、路径或空格':
    'Enter only the hostname or IP, without protocol prefix, path or spaces',
  'proxy.corp.local 或 socks-proxy.local': 'proxy.corp.local or socks-proxy.local',
  代理端口: 'Proxy port',
  请输入代理端口: 'Please enter the proxy port',
  '端口范围为 1 - 65535': 'Port must be between 1 and 65535',
  代理用户名: 'Proxy username',
  '可选；如果代理服务器需要身份验证，请填写用户名与密码。':
    'Optional; if the proxy requires authentication, enter the username and password.',
  可选: 'Optional',
  代理密码: 'Proxy password',
  '已保存代理密码，留空则保持不变；只有实例管理员可重新设置。':
    'A proxy password is saved; leave empty to keep it. Only instance admins can reset it.',
  '可选；密码加密存储，保存后不会再回传给前端。':
    'Optional; the password is stored encrypted and is never returned to the frontend after saving.',
  '已保存，留空保持不变': 'Saved; leave empty to keep it',
  清除已保存的代理密码: 'Clear the saved proxy password',
  生效范围: 'Scope',
  '扫描 Git 仓库（HTTPS）': 'Git repository scan (HTTPS)',
  '扫描 Git 仓库（SSH 隧道）': 'Git repository scan (SSH tunnel)',
  '变更检测拉取与 diff': 'Change detection fetch and diff',
  连接测试: 'Connection test',
  '使用当前表单中的代理配置，从 TestMind 服务端发起真实连接测试。':
    'Runs a real connection test from the TestMind server using the proxy settings in this form.',
  测试目标: 'Test target',
  '测试目标（可选）：gitlab.example.com:443': 'Test target (optional): gitlab.example.com:443',
  测试连接: 'Test connection',
  '留空仅测试代理端口连通性、SOCKS5 握手与认证；填写 host:port 可进一步验证经代理是否能够访问目标地址。':
    'Leave empty to test only proxy port connectivity, SOCKS5 handshake and authentication; enter host:port to also verify that the target is reachable through the proxy.',
  代理连接成功: 'Proxy connection succeeded',
  '代理连接成功 · {latency} ms': 'Proxy connection succeeded · {latency} ms',
  代理连接失败: 'Proxy connection failed',
  保存代理配置: 'Save proxy configuration',
  '若服务器访问内网 GitLab 需要 VPN 或专线，请确保本机部署环境的网络可经由此代理访问目标仓库。':
    'If reaching the internal GitLab server requires a VPN or dedicated line, make sure the network of the deployment environment can reach the target repository through this proxy.',
  '已重新生成 SSH 密钥对，请更新 Git 仓库中的公钥':
    'SSH key pair regenerated; please update the public key in your Git repository',
  'SSH 密钥已更新，请确认 Git 仓库中的公钥已同步更新':
    'SSH key updated; make sure the public key in your Git repository has been updated accordingly',
  '复制失败，请手动选择公钥文本复制': 'Copy failed; please select and copy the public key manually',
  'SSH 公钥已复制': 'SSH public key copied',
  '每个账号拥有独立的 SSH 密钥对': 'Each account has its own SSH key pair',
  '使用 SSH 地址扫描 Git 仓库时，系统会以当前账号的私钥拉取代码。私钥加密保存在服务端且不会回传，只有你本人可以查看与修改自己的密钥。':
    'When scanning a Git repository via an SSH URL, the system pulls code with your account private key. The private key is stored encrypted on the server and never returned; only you can view or modify your own key.',
  仅本人可见: 'Private to you',
  '获取 SSH 密钥失败': 'Failed to load SSH key',
  当前账号密钥: 'Current account key',
  '{algorithm} 已就绪': '{algorithm} ready',
  '将此公钥添加到 Git 仓库的 Deploy Keys（推荐只读权限）或账号 SSH Keys 后即可拉取代码。':
    'Add this public key to the repository Deploy Keys (read-only recommended) or your account SSH Keys to clone code.',
  已复制: 'Copied',
  复制公钥: 'Copy public key',
  '公钥 Public Key': 'Public Key',
  '添加到 Git 仓库 Deploy Keys / SSH Keys': 'Add to the Git repository Deploy Keys / SSH Keys',
  算法: 'Algorithm',
  备注: 'Comment',
  指纹: 'Fingerprint',
  '如何在 Git 仓库中添加公钥': 'How to add the public key to a Git repository',
  复制当前账号公钥: 'Copy the current account public key',
  '点击上方「复制公钥」，完整复制以 ssh-ed25519 开头的公钥文本。':
    'Click "Copy public key" above to copy the full public key text starting with ssh-ed25519.',
  '添加到 Git 仓库': 'Add it to the Git repository',
  'GitLab 进入项目': 'In GitLab, go to',
  '；GitHub 进入': '; in GitHub, go to',
  '。粘贴公钥并建议仅保留只读权限。':
    '. Paste the public key and preferably grant read-only access.',
  '使用 SSH 地址扫描仓库': 'Scan the repository with an SSH URL',
  '编辑项目时选择 SSH 协议并填入 SSH 仓库地址（保留端口，例如 ssh://git@gitlab.example.com:8022/team/app.git），保存后在「接口列表」点击「扫描 Git 仓库」。':
    'When editing the project, choose the SSH protocol and enter the SSH repository URL (keeping the port, e.g. ssh://git@gitlab.example.com:8022/team/app.git). After saving, click "Scan Git repository" in "Endpoints".',
  更换密钥对: 'Replace key pair',
  '重新生成或导入自定义私钥后，旧公钥会立即失效，需要同步更新 Git 仓库中的 Deploy Key 才能继续扫描私有仓库。':
    'After regenerating or importing a custom private key, the old public key becomes invalid immediately; update the Deploy Key in your Git repository to keep scanning private repositories.',
  '重新生成密钥对？': 'Regenerate the key pair?',
  '旧公钥将立即失效，需要重新添加到 Git 仓库。':
    'The old public key becomes invalid immediately and must be added to the Git repository again.',
  重新生成: 'Regenerate',
  重新生成密钥对: 'Regenerate key pair',
  导入自定义私钥: 'Import custom private key',
  '私钥使用实例主密钥加密存储，接口不会返回私钥内容；其他成员无法查看或修改你的密钥。':
    'The private key is stored encrypted with the instance master key and never returned by the API; other members cannot view or modify your key.',
  '导入自定义 SSH 私钥': 'Import custom SSH private key',
  验证并保存: 'Verify and save',
  替换后旧密钥立即失效: 'The old key becomes invalid immediately after replacement',
  '仅支持未设置口令的 OpenSSH / PEM 私钥，系统会根据私钥自动推导并保存对应公钥与指纹。':
    'Only passphrase-free OpenSSH / PEM private keys are supported; the system derives and saves the matching public key and fingerprint automatically.',
  私钥内容: 'Private key',
  请输入私钥内容: 'Please enter the private key',
  '请粘贴完整的私钥文本（包含 BEGIN / END 行），提交后系统会自动校验格式。':
    'Paste the full private key text (including the BEGIN / END lines); the format is validated automatically on submit.',
  '备注（可选）': 'Comment (optional)',
  '将显示在公钥末尾，便于在 Git 仓库中识别，例如 user@laptop。':
    'Shown at the end of the public key to identify it in the Git repository, e.g. user@laptop.',
  '例如：worker@office': 'For example: worker@office',
};
