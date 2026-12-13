"""guided_packs helpers: _GUIDED_PACK_FALLBACK_SPECS."""

from __future__ import annotations

_GUIDED_PACK_FALLBACK_SPECS = {'resource_knowledge': {'practice': {'title': ('Practice: Turn a resource into trusted knowledge',
                                               '练习：把资料变成可信知识'),
                                     'status': 'needs_primer',
                                     'scenario_pack': 'resource_knowledge',
                                     'why_now': ('A resource becomes useful only when its provenance and one '
                                                 'concept are explicit.',
                                                 '只有来源和一个概念明确时，资料才能真正用于学习。'),
                                     'problem_statement': ('Extract one trusted knowledge atom and queue its '
                                                           'next card.',
                                                           '提取一个可信知识原子，并排入它的下一张卡。'),
                                     'suggested_workspace_action': ('Read the resource before extracting one '
                                                                    'precise concept.',
                                                                    '提取一个精确概念前，先阅读资料。'),
                                     'deliverable': ('One knowledge atom with provenance and one next card.',
                                                     '一个带来源的知识原子和一张下一步卡。'),
                                     'validation_method': ('Confirm the resource is trusted before using it.',
                                                           '使用前确认资料可信。')},
                        'flash': {'title': ('Flash: Resource provenance', '闪记：资料溯源'),
                                  'status': 'needs_primer',
                                  'scenario_pack': 'resource_knowledge',
                                  'why_now': ('Recall the source and concept before treating resource content as '
                                              'learned knowledge.',
                                              '在将资料内容当作已掌握知识前，先回忆来源与概念。'),
                                  'validation_method': ('Check the indexed resource and its trust state.',
                                                        '核对已索引资料及其可信状态。'),
                                  'knowledge_type': 'resource_knowledge',
                                  'question': ('What provenance and concept must a trusted resource knowledge '
                                               'atom retain?',
                                               '一个可信资料知识原子必须保留哪些来源和概念信息？'),
                                  'context': ('Tie the answer to the indexed resource, not a generic summary.',
                                              '将答案绑定到已索引资料，不要只给出泛化摘要。'),
                                  'expected_answer': ('Name the resource, its trust state, the extracted '
                                                      'concept, and the next card it supports.',
                                                      '说明资料、其可信状态、提取概念和它支持的下一张卡。')}},
 'dependency_mastery': {'practice': {'title': ('Practice: Verify one dependency/API capability',
                                               '练习：验证一项依赖/API 能力'),
                                     'status': 'needs_primer',
                                     'scenario_pack': 'dependency_mastery',
                                     'why_now': ('Mastery needs one verified output in the real API context.',
                                                 '掌握需要在真实 API 上下文中产生一个已验证输出。'),
                                     'problem_statement': ('Use one real dependency/API capability and verify '
                                                           'one output.',
                                                           '使用一项真实依赖/API 能力并验证一个输出。'),
                                     'suggested_workspace_action': ('Keep the exercise to one API call and one '
                                                                    'check.',
                                                                    '将练习限定为一次 API 调用和一次检查。'),
                                     'deliverable': ('One verified output and one safe usage note.',
                                                     '一个已验证输出和一条安全使用笔记。'),
                                     'validation_method': ('Run one focused check against the dependency/API '
                                                           'output.',
                                                           '针对依赖/API 输出运行一次聚焦检查。')},
                        'flash': {'title': ('Flash: Dependency/API safe usage', '闪记：依赖/API 安全使用'),
                                  'status': 'needs_primer',
                                  'scenario_pack': 'dependency_mastery',
                                  'why_now': ('Recall a capability, sharp edge, and safe rule before relying on '
                                              'the API.',
                                              '依赖 API 前，先回忆一项能力、一个边缘与一条安全规则。'),
                                  'validation_method': ('Check the answer against one real usage context.',
                                                        '用一个真实使用上下文核对答案。'),
                                  'knowledge_type': 'dependency_mastery',
                                  'question': ('What capability, sharp edge, and safe usage rule matter for this '
                                               'dependency/API?',
                                               '这个依赖/API 的哪项能力、边缘和安全使用规则最重要？'),
                                  'context': ('Answer from one declared dependency/API context.',
                                              '从一个已声明的依赖/API 上下文作答。'),
                                  'expected_answer': ('State one capability, one sharp edge, and one safe rule '
                                                      'tied to the real context.',
                                                      '说明一项能力、一个边缘和一条绑定真实上下文的安全规则。'),
                                  'hint_ladder': [('Start with the verified import, call, or declaration.',
                                                   '先从已验证的导入、调用或声明开始。'),
                                                  ('Name one observable output before describing an edge case.',
                                                   '先说明一个可观察输出，再描述边缘情况。')],
                                  'feedback': {'correct': ('Good. The API claim is tied to a verified use and '
                                                           'output.',
                                                           '很好。这个 API 判断已绑定到可验证的使用与输出。'),
                                               'incorrect': ('Return to the verified usage and record one '
                                                             'observable output.',
                                                             '回到已验证的使用处，记录一个可观察输出。')},
                                  'common_mistakes': [('Treating a package name or free-form hint as proof of '
                                                       'usage.',
                                                       '把包名或自由提示当作使用证据。'),
                                                      ('Claiming mastery without one checked output.',
                                                       '没有一个已检查输出就声称已掌握。')],
                                  'next_after_completion': ('Return with the verified output and one checked '
                                                            'edge case.',
                                                            '带回已验证输出和一个已检查的边缘情况。')}},
 'remote_workspace': {'practice': {'title': 'Practice: Verify the remote workspace boundary',
                                   'status': 'needs_primer',
                                   'scenario_pack': 'remote_workspace',
                                   'scenario': 'You are coaching through Remote SSH, WSL, tunnels, or a dev '
                                               'container and need one honest boundary check before deeper work.',
                                   'problem_statement': 'Prove which machine owns the workspace files, which '
                                                        'credential mode is safe, and how Trainer should explain '
                                                        'that boundary before any deeper coaching continues.',
                                   'suggested_workspace_action': 'Inspect one real workspace URI or path, then '
                                                                 'explain the safe credential mode in one '
                                                                 'sentence before touching code.',
                                   'api_hints': ['detectRemoteWorkspaceType(uri)',
                                                 'getRecommendedCredentialMode(workspaceType)',
                                                 'isCredentialModeSecureForWorkspace(mode, workspaceType)'],
                                   'constraints': ['Do not patch project files just to test the remote boundary.',
                                                   'Keep the proof to one workspace path, one credential '
                                                   'decision, and one recovery note.'],
                                   'deliverable': 'A short remote-boundary judgment with one confirmed workspace '
                                                  'path and one credential-mode decision.',
                                   'self_check': ['Can you name which host owns the workspace files?',
                                                  'Can you explain whether the API key should stay local or '
                                                  'remote here?',
                                                  'Did you verify one real path or storage boundary without '
                                                  'changing project code?'],
                                   'validation_method': 'Read the current workspace metadata, name the remote '
                                                        'type, and confirm one concrete path or credential '
                                                        'boundary.',
                                   'stuck_recovery': 'If the path story is fuzzy, stop and prove only one thing: '
                                                     'which host owns the workspace files.',
                                   'reflection_prompt': 'Which part of the remote boundary was unclear before '
                                                        'you checked a real path?',
                                   'hint_ladder': ['Start with the workspace URI or remote name.',
                                                   'Then decide whether credentials should stay local or remote.',
                                                   'Finally prove the boundary with one real path or storage '
                                                   'fact.'],
                                   'common_mistakes': ['Assuming every remote machine should store the API key '
                                                       'remotely.',
                                                       'Treating the resource sandbox like the project workspace '
                                                       'boundary.'],
                                   'learner_deliverables': ['Name the remote workspace type and the host that '
                                                            'owns the files.',
                                                            'Confirm whether the API key should stay local or '
                                                            'remote for this workspace.',
                                                            'Bring back one concrete path or setting that proves '
                                                            'the boundary.'],
                                   'verification_steps': ['Capture the current remote surface (SSH / tunnels / '
                                                          'dev container / WSL / local).',
                                                          'Confirm one resolved workspace path or mount point.',
                                                          'Explain the safe credential mode and why Trainer '
                                                          'should use it here.'],
                                   'expected_symbols': ['detectRemoteWorkspaceType',
                                                        'getRecommendedCredentialMode',
                                                        'isCredentialModeSecureForWorkspace'],
                                   'success_signal': 'You can explain the remote boundary in one sentence and '
                                                     'support it with one real path or credential fact.',
                                   'return_with': 'Return with the remote type, the confirmed path, and the '
                                                  'credential decision.',
                                   'next_after_completion': 'Return with the remote boundary proof'},
                      'flash': {'title': 'Flash: Remote workspace boundary',
                                'scenario_pack': 'remote_workspace',
                                'knowledge_type': 'engineering_concept',
                                'question': 'When should Trainer keep the API key local instead of storing it in '
                                            'the workspace for a remote VS Code session?',
                                'context': 'Use the remote workspace boundary before trusting deeper coaching.',
                                'expected_answer': 'Keep the key local with ui_proxy when the remote host is '
                                                   'shared or not fully trusted. Use workspace_secret only when '
                                                   'the remote machine and file boundary are understood and '
                                                   'trustworthy.',
                                'hint_ladder': ['Start with the workspace type: SSH, tunnels, dev container, '
                                                'WSL, or local.',
                                                'Then ask which host owns the files and secret storage.',
                                                'Only after that decide whether credentials should stay local or '
                                                'remote.'],
                                'feedback': {'correct': 'Good. You tied credential mode to trust and host '
                                                        'ownership.',
                                             'incorrect': 'Decide the host and trust boundary first, then choose '
                                                          'the credential mode.'},
                                'common_mistakes': ['Assuming every remote machine should store the API key '
                                                    'remotely.',
                                                    'Treating the resource sandbox like the project workspace '
                                                    'boundary.'],
                                'next_after_completion': 'Return with the boundary rule, then continue the '
                                                         'paired remote practice step.'}},
 'debug_loop': {'practice': {'title': 'Practice: Narrow the debug loop',
                             'status': 'needs_primer',
                             'scenario_pack': 'debug_loop',
                             'scenario': 'A file is failing and you need one minimal VS Code debug loop before '
                                         'changing more code.',
                             'problem_statement': 'Build one minimal debug loop that reproduces the issue, stops '
                                                  'where the state first changes, and returns one verified '
                                                  'finding.',
                             'suggested_workspace_action': 'Pick one failing command or file, set the first '
                                                           'useful breakpoint at the state boundary, and run the '
                                                           'smallest repro.',
                             'api_hints': ['launch.json configurations',
                                           'Conditional breakpoints and exception breakpoints',
                                           'Watch expressions or Debug Console for the first bad value'],
                             'constraints': ['Do not refactor while you still cannot reproduce the bug.',
                                             'Prefer one breakpoint and one failing path over a full debug '
                                             'tour.'],
                             'deliverable': 'A reproducible failing step plus one verified explanation of where '
                                            'the state diverges.',
                             'self_check': ['Can you reproduce the failure on demand?',
                                            'Did at least one breakpoint or exception pause at the right '
                                            'boundary?',
                                            'Can you name the first wrong value or branch, not just the final '
                                            'symptom?'],
                             'validation_method': 'Reproduce once, pause at the boundary, and record the first '
                                                  'verified bad state.',
                             'stuck_recovery': 'If every breakpoint feels noisy, move it earlier and choose the '
                                               'first state transition you can explain.',
                             'reflection_prompt': 'What did the debugger prove that logs or guesswork did not?',
                             'hint_ladder': ['Start by making the failure repeat on demand.',
                                             'Then move the breakpoint earlier until the state first changes.',
                                             'Only after that record the first wrong value or branch.'],
                             'common_mistakes': ['Changing code before the failure is reproducible.',
                                                 'Setting breakpoints after the state is already corrupted.'],
                             'learner_deliverables': ['Write down the smallest repro step.',
                                                      'Pause at the first useful breakpoint or exception '
                                                      'boundary.',
                                                      'Record the first verified wrong value, branch, or missing '
                                                      'state.'],
                             'verification_steps': ['Run the smallest failing repro.',
                                                    'Pause at the first useful breakpoint or exception.',
                                                    'Write down the first verified wrong value or branch.'],
                             'expected_symbols': ['launch.json', 'breakpoint', 'Debug Console'],
                             'success_signal': 'You can state where the bad state first appears and what '
                                               'evidence proved it.',
                             'return_with': 'Return with the repro step, the pause location, and the first wrong '
                                            'value.',
                             'next_after_completion': 'Return with the debug evidence'},
                'flash': {'title': 'Flash: Minimal debug loop',
                          'scenario_pack': 'debug_loop',
                          'knowledge_type': 'engineering_concept',
                          'question': 'What is the smallest trustworthy debug loop before you change code?',
                          'context': 'The goal is to prove where the bad state begins, not to tour the whole '
                                     'stack.',
                          'expected_answer': 'Reproduce the failure, pause at the first useful breakpoint or '
                                             'exception boundary, and record the first verified wrong value or '
                                             'branch before editing.',
                          'hint_ladder': ['Start with a failing repro you can repeat.',
                                          'Then pause where the state first changes, not where the symptom ends.',
                                          'Only after that record the first wrong value or branch.'],
                          'feedback': {'correct': 'Nice. The loop is small enough to trust.',
                                       'incorrect': 'Shrink the loop to one repro, one pause, and one verified '
                                                    'finding.'},
                          'common_mistakes': ['Changing code before the failure is reproducible.',
                                              'Putting breakpoints after the state is already corrupted.'],
                          'next_after_completion': 'Return with the debug rule, then open the paired practice '
                                                   'card in the real failure path.'}},
 'function_guidance': {'practice': {'title': 'Practice: Recover a function contract with editor guidance',
                                    'status': 'needs_primer',
                                    'scenario_pack': 'function_guidance',
                                    'scenario': 'You need to understand an unfamiliar function using hover, '
                                                'signature help, definition, and one real call site.',
                                    'problem_statement': 'Use VS Code function guidance to recover one '
                                                         "function's contract: what it expects, what it returns, "
                                                         'and which call site proves it.',
                                    'suggested_workspace_action': 'Start from one live call site, then inspect '
                                                                  'hover, signature help, and definition before '
                                                                  'editing anything.',
                                    'api_hints': ['Hover / Peek Definition',
                                                  'Signature Help (parameter hints)',
                                                  'Go to Definition / Find All References'],
                                    'constraints': ['Do not copy an implementation before you understand the '
                                                    'contract.',
                                                    'Keep the investigation to one function and one call site.'],
                                    'deliverable': 'A short function-contract note plus one learner-authored '
                                                   'change or explanation that respects it.',
                                    'self_check': ['Can you name the parameters and return shape?',
                                                   'Did you inspect at least one real caller?',
                                                   'Can you explain one common misuse before editing?'],
                                    'validation_method': 'Cross-check hover, signature help, and one real '
                                                         'reference until the contract is stable.',
                                    'stuck_recovery': 'If the signature is still vague, stop editing and inspect '
                                                      'one more real caller or type definition.',
                                    'reflection_prompt': 'Which editor hint gave the missing piece: hover, '
                                                         'signature help, definition, or references?',
                                    'hint_ladder': ['Hover is the fast summary, not the final proof.',
                                                    'Signature help is strongest when you are inside a real call '
                                                    'site.',
                                                    'Definition and references confirm what really owns the '
                                                    'contract.'],
                                    'common_mistakes': ['Treating autocomplete as a verified contract.',
                                                        'Reading the hover text without checking a real caller '
                                                        'or definition.'],
                                    'learner_deliverables': ['Open one real call site.',
                                                             'Confirm the parameter and return contract from '
                                                             'editor guidance or definition.',
                                                             'Explain one misuse or edge case before editing.'],
                                    'verification_steps': ['Check hover or signature help from a live call site.',
                                                           'Open the definition or a real caller/reference.',
                                                           'Write down the contract and one safe next edit.'],
                                    'expected_symbols': ['Hover', 'Signature Help', 'Go to Definition'],
                                    'success_signal': 'You can explain the function contract and make one small '
                                                      'safe change without guessing.',
                                    'return_with': 'Return with the function contract, one checked call site, '
                                                   'and the safe next edit.',
                                    'next_after_completion': 'Return with the function contract'},
                       'flash': {'title': 'Flash: Function guidance contract',
                                 'scenario_pack': 'function_guidance',
                                 'knowledge_type': 'engineering_concept',
                                 'question': 'What do hover, signature help, and go-to-definition each prove '
                                             'about a function?',
                                 'context': 'Use editor guidance to verify a contract before you edit a live '
                                            'call site.',
                                 'expected_answer': 'Hover gives the quick summary, signature help confirms '
                                                    'parameters at the call site, and go-to-definition plus real '
                                                    'references prove the actual implementation boundary.',
                                 'hint_ladder': ['Hover is the fast summary, not the final proof.',
                                                 'Signature help is strongest when you are inside a real call '
                                                 'site.',
                                                 'Definition and references confirm what really owns the '
                                                 'contract.'],
                                 'feedback': {'correct': 'Good. You separated quick hints from the real source '
                                                         'of truth.',
                                              'incorrect': 'Distinguish quick editor hints from the definition '
                                                           'and live call sites that prove the contract.'},
                                 'common_mistakes': ['Treating autocomplete as a verified contract.',
                                                     'Reading the hover text without checking a real caller or '
                                                     'definition.'],
                                 'next_after_completion': 'Return with the contract rule, then recover one real '
                                                          'call site in the paired practice step.'}}}
