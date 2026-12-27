<div align="center">
<h1>مايسترو (MAESTRO)</h1>
<sub>Multi-Agent Execution, Strategy &amp; Task Routing Orchestrator</sub>
</div>

[English](README.md)

## ما هو

مايسترو مهارة للوكلاء ترافقها أداة أوامر صغيرة مكتوبة بـ Node. تجعل الوكيل الرئيسي في بيئة البرمجة منسّقًا ومعماريًا ومراجعًا. الوكيل الرئيسي لا يعدّل كود المنتج بنفسه أبدًا. يخطط للعمل، ويناقش معك القرارات المفتوحة في ملف `QUESTIONS.md`، ويقسّم العمل إلى مراحل قابلة للتحقق. ويفوّض كل مهمة: إلى وكلاء فرعيين أصليين افتراضيًا، أو إلى أداة برمجة خارجية عبر سطر الأوامر مع العلم `-d`. وبدون `-d` لا تعمل أي أداة خارجية أبدًا، ومع خطافات المشروع (`-h`) يفرض الحارس ذلك. ولا يقبل أي مهمة إلا بدليل: الفرق الفعلي، وفحوص تشغّلها الأداة بنفسها، ومراجعة مستقلة.

## كيف يعمل

كل خطوة بوابة، والأداة ترفض تخطي أي بوابة. المخططات الأربعة التالية تبيّن ما يفعله الأمر، ودورة الحياة، ومسار مهمة واحدة، والخطافات.

### ما يفعله الأمر

```mermaid
flowchart TD
  a1["maestro [-d] [-h]"] --> a2{"wizard done?"}
  a2 -->|"no, in a terminal"| a3["ask once for the default CLI"]
  a2 -->|"no, no terminal"| a4["exit 1, print the two headless commands"]
  a2 -->|"yes"| a5{"project initialized?"}
  a3 --> a5
  a5 -->|"yes"| a6["record the session: native, or cli with -d"]
  a5 -->|"no"| a7{"-h given?"}
  a6 --> a7
  a7 -->|"yes"| a8["install the project hooks for the host"]
  a7 -->|"no"| a9["print status and the next allowed step"]
  a8 --> a9
```

الأمر `maestro` وحده ينفّذ ثلاث خطوات بترتيب ثابت: فحص معالج الإعداد، ثم تسجيل الجلسة، ثم الخطافات. سجل الجلسة يُكتب في `.maestro/session/current.json`، ولا يُكتب إلا في مشروع مهيّأ. وبدون طرفية يوقف المعالج التشغيل، فلا يثبّت العلم `-h` شيئًا قبل إتمام المعالج. وتعرض الحالة الجذر، والحالة الحالية، وحالة الخطة، والحالات التالية المسموحة، والأداة الافتراضية.

### دورة الحياة والبوابات

```mermaid
flowchart TD
  s0["initialized"] -->|"GOAL.md not empty + maestro goal check"| s1["goal_defined"]
  s1 --> s2["analyzing"]
  s2 --> s3["planning"]
  s3 -->|"PLAN.md + valid QUESTIONS.md"| s4["questions_open"]
  s4 --> s5["discussing"]
  s4 -.->|"revise the plan"| s3
  s5 -.->|"reopen questions"| s4
  s5 -->|"0 open questions, plan approve"| s6["plan_approved"]
  s6 -.->|"re-plan"| s3
  s6 -->|"plan freeze"| s7["plan_frozen"]
  s7 -->|"a phase with acceptance tests"| s8["executing"]
  s8 -->|"all phases accepted + clean audit"| s9["final_audit"]
  s9 -.->|"fix findings, plan unchanged"| s8
  s9 -->|"audit final, 0 critical + clean audit"| s10["reporting"]
  s10 -->|"FINAL-REPORT.md + clean audit"| s11["archived"]
```

يكتب الوكيل الهدف والقيود ومعايير نجاح قابلة للاختبار، ثم يحلل وكلاء فرعيون خفيفون المستودع، ثم يكتب الوكيل ملف `PLAN.md` وملفًا لكل مرحلة. القرارات التي تحتاجك تُكتب في `QUESTIONS.md`، ولكل سؤال سبب وثلاثة خيارات بمزاياها وعيوبها وخانة لإجابتك الخاصة. تجيب أنت، وتُعدَّل الخطة، ثم تعتمدها بكلماتك، وبعدها يحفظ التجميد بصمات الخطة وملفات المراحل، ولا تُضاف مرحلة بعده. ويمكن لكل حالة غير نهائية أن تنتقل إلى `suspended` ثم تعود إليها. وكل تغيير في الحالة يضيف سطرًا واحدًا مسلسلًا بالبصمات إلى السجل `.maestro/project/history.jsonl`. التفاصيل في [references/lifecycle.md](references/lifecycle.md).

### مهمة واحدة من العقد إلى القبول

```mermaid
flowchart TD
  c1["phase start: acceptance tests already on disk"] --> c2["task add: 9-field contract"]
  c2 --> c3["maestro delegate --tier light, specialized or heavy"]
  c3 -->|"light or specialized"| c4["native subagent"]
  c3 -->|"heavy"| c5["native subagent, or with -d a CLI implementer through the vendored relay: claude, codex, kimi, opencode, zcode"]
  c4 --> c6["executor writes, evidence stored under .maestro/evidence"]
  c5 --> c6
  c6 --> c7["task returned"]
  c7 --> c8["review diff"]
  c8 --> c9["review verify, run by maestro"]
  c9 --> c10["review independent, reviewer is not the implementer"]
  c10 --> c11{"accept?"}
  c11 -->|"yes"| c12["task accept"]
  c11 -->|"no"| c13["task rework"]
  c13 --> c3
  c12 --> c14["phase evidence"]
  c14 --> c15["phase close"]
```

كل مهمة صغيرة تذهب إلى منفّذ بعقد من تسعة حقول. المهمة الأصلية تعود بالأمر `maestro task returned`، وتشغيل أداة سطر الأوامر يُعلَّم عائدًا عند انتهاء وسيط التشغيل. تحفظ الأداة الفرق الفعلي وتشغّل أوامر التحقق بنفسها، ويكتب مراجع مستقل (غير المنفّذ) تقريره. ولا تُغلق المرحلة إلا بقبول كل المهام، وتسجيل تحقق تشغّله الأداة، ونتيجة نظيفة من `maestro audit verify`. وفي النهاية يدقق مراجع مستقل النتيجة كاملة، ويكتب الوكيل ملف `FINAL-REPORT.md`، ثم تُؤرشف الجلسة ويُتحقق من الأرشيف.

### الخطافات أثناء الجلسة

```mermaid
flowchart TD
  h1["SessionStart"] --> h1a["restore from the newest verified archive, or inject status and next action"]
  h2["PreToolUse"] --> h2a{"who writes, and where?"}
  h2a -->|"main agent, product code"| h2b["deny"]
  h2a -->|"main agent, .maestro notes"| h2c["allow"]
  h2a -->|"executor or subagent"| h2d{"executing, with a phase in progress?"}
  h2d -->|"yes"| h2e["allow"]
  h2d -->|"no"| h2f["deny"]
  h3["PostToolUse"] --> h3a["one attribution line in .maestro/audit/changes.jsonl"]
  h4["PreCompact, on ZCode at Stop"] --> h4a["write the archive and verify its hash"]
  h5["SessionEnd"] --> h5a["final checkpoint"]
```

تعمل الحماية قبل كل استدعاء لأداة كتابة أو أداة أوامر، وتسجل كل منع في `.maestro/audit/guard.log`. وبعض الملفات التي تملكها الأداة داخل `.maestro/`، مثل ملف الحالة، ممنوعة على الجميع. وتسمح أسطر التدقيق للأمر `maestro audit verify` بتسمية كل ملف تغيّر ولا يُنسب إلى منفّذ. وخطاف التوقف يكتب أيضًا نقطة حفظ دورية. وبيئة ZCode لا تملك خطاف ما قبل الضغط ولا خطاف نهاية الجلسة، وبيئة OpenCode تحصل على الحماية والتدقيق فقط. أحداث الخطافات لكل بيئة في [references/hooks.md](references/hooks.md).

## المتطلبات

- Node.js بالإصدار ١٨ أو أحدث. الأداة لا تحتاج أي اعتماديات. والأمر `npx` المستخدم في طريقة التثبيت الأولى يأتي مع npm.
- git. بوابة التدقيق تحتاجه: في مشروع بلا git لا يمكن أن ينجح أمر التدقيق، فلا يمكن إغلاق أي مرحلة.
- اختياري، للعلم `-d`: أداة أو أكثر من أدوات البرمجة التالية: `claude` و `codex` و `kimi` و `opencode` و `zcode`. هذه هي المحركات المدعومة وحدها، وهي مأخوذة من النسخة المضمّنة من مستودع delegate-skills بالإصدار v0.5.0.

## التثبيت

خطوتان، وكلتاهما مطلوبة: الخطوة الأولى تثبّت المهارة، والخطوة الثانية تجعل الأمر `maestro` يعمل.

### الخطوة الأولى: تثبيت المهارة

#### عبر npx (الطريقة الموصى بها)

أداة `skills` تنسخ مجلد المهارة كاملًا، باسم `maestro`، إلى مجلد المهارات في بيئتك. وهي الطريقة نفسها التي يُثبَّت بها [delegate-skills](https://github.com/amElnagdy/delegate-skills).

```bash
# لكل المشاريع (على مستوى المستخدم)
npx skills add Xenos-ink/MAESTRO-SKILL -g

# لمشروع واحد (شغّله في جذر المشروع)
npx skills add Xenos-ink/MAESTRO-SKILL

# لبيئة محددة، مثلًا Claude Code
npx skills add Xenos-ink/MAESTRO-SKILL -a claude-code

# معاينة: عرض المهارات في المستودع دون تثبيت
npx skills add Xenos-ink/MAESTRO-SKILL --list
```

شغّل `npx skills add --help` لمعرفة أسماء الوكلاء التي تدعمها أداة skills. والمعاينة تجد مهارة واحدة اسمها `maestro`. وفي Claude Code يصل التثبيت لمشروع واحد إلى المجلد `.claude/skills/maestro`.

#### التثبيت اليدوي

استنسخ المستودع داخل مجلد المهارات في بيئتك، في مجلد اسمه `maestro`:

```bash
# في Claude Code لكل المشاريع (ماك ولينكس و Git Bash)
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git ~/.claude/skills/maestro
# في Claude Code لمشروع واحد (شغّله في جذر المشروع)
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git .claude/skills/maestro
# في Kimi Code
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git ~/.kimi-code/skills/maestro
```

```powershell
# في Claude Code لكل المشاريع (PowerShell على ويندوز)
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git "$HOME\.claude\skills\maestro"
```

في Codex و OpenCode و ZCode: استنسخه داخل مجلد المهارات في البيئة إن وُجد. وإلا فاطلب من الوكيل أن يقرأ ملف `SKILL.md` من المجلد الذي استنسخته. راجع قسم التوافق لمعرفة حدود الاختبار لكل بيئة.

### الخطوة الثانية: جعل الأمر `maestro` متاحًا

الخطوة الأولى تنسخ المجلد فقط، ولا تضيف `maestro` إلى مسار النظام (PATH). يكفي أمر واحد تشغّله من طرفيتك أنت على مجلد المهارة المثبَّت.

بعد `npx skills add ... -g` اربط من المجلد `~/.agents/skills/maestro`. هناك تحفظ أداة skills النسخة الأصلية، ومجلدات البيئات مثل `~/.claude/skills/maestro` تشير إليها. وهو موجود أيًّا كانت البيئات التي اخترتها، وهو المجلد الذي يحدّثه `npx skills update`:

```bash
node ~/.agents/skills/maestro/bin/maestro.js link
```

```powershell
node $HOME\.agents\skills\maestro\bin\maestro.js link
```

وبعد الاستنساخ اليدوي اربط من المجلد الذي استنسخت فيه، مثلًا:

```bash
node ~/.claude/skills/maestro/bin/maestro.js link
```

الأمر `maestro link` يشغّل `npm link` داخل مجلد المهارة: فيصبح الأمر العام `maestro` رابطًا رمزيًا إلى ذلك المجلد، فيشغّل دائمًا الشيفرة الحالية فيه. ثم يتحقق من الرابط ويطبع مجلد npm الذي استقبل الأمر، ويجب أن يكون هذا المجلد ضمن مسار النظام (وهو كذلك عادةً). وتشغيل `npm link` بنفسك داخل المجلد، أو `npm install -g <skill folder>`، يؤدي النتيجة نفسها. في التثبيت لمشروع واحد يكون المجلد هو `.claude/skills/maestro` داخل المشروع، ولبيئة أخرى استخدم المجلد الذي ثبّتّ فيه المهارة. هذه الخطوة لا تحتاج اتصالًا بالشبكة ولا تضيف أي اعتماديات.

وينسخ `maestro link` أيضًا كل مهارة مستقلة داخل مجلد المهارة إلى جوار `maestro` في مجلدات المهارات نفسها — `/maestro-review` و`/maestro-test` و`/maestro-setup` — كرابط junction على ويندوز، أو رابط رمزي في الأنظمة الأخرى، أو نسخة حين تُرفض الروابط. ولا يحذف `maestro unlink` إلا ما أنشأه MAESTRO، ويعرض `maestro doctor` حالتها. وتسجّل النسخة ما نُسخ منها، فيحدّث التحديث النسخة التي لم تلمسها، ويُبقي `maestro unlink` أي ملف أضفته أو غيّرته داخلها ويعرض ما أبقاه.

للتحقق:

```bash
maestro --version
maestro --help
```

وهذه الصيغة تعمل دائمًا حتى بدون مسار النظام: `node ~/.agents/skills/maestro/bin/maestro.js <command>` (أو المجلد الذي استنسخت فيه). والمهارة تقبل الطريقتين. الخطافات المثبتة تستدعي مجلد المهارة بمساره الكامل، فإذا نقلت المجلد أو أعدت تثبيته فأعد تشغيل `maestro -h` في كل مشروع. والأمر `maestro unlink` يزيل الأمر العام مرة أخرى.

لتشغيل الاختبارات داخل مجلد المهارة (لا يوجد شيء يلزم تثبيته قبلها):

```bash
cd ~/.claude/skills/maestro
npm test
```

### التحديث

أمر واحد تشغّله من طرفيتك أنت، لا داخل جلسة وكيل أبدًا (فهناك يرفض بالرمز `OWNER_TERMINAL_REQUIRED` ولا يغيّر شيئًا). شغّله داخل مشروع ليُحدِّث خطافات ذلك المشروع أيضًا:

```bash
maestro update            # update, relink, verify, refresh hooks, report
maestro update --dry-run  # print what each step would do; changes nothing
```

ينفّذ خمس خطوات ويطبع سطرًا واحدًا لكل خطوة (`step N: <name>: ok|skipped|failed`):

١. تحديث مجلد المهارة: `git pull --ff-only` إن كان المجلد نسخة git مستنسخة (التثبيت اليدوي)، وإلا `npx -y skills update maestro -g -y` إن كانت أداة skills هي التي ثبّتته. وإن لم ينطبق أيّ منهما تفشل الخطوة وتذكر أمر إعادة التثبيت.
٢. الربط: مثل `maestro link` تمامًا.
٣. التحقق: يجب أن ينجح كلٌّ من `maestro --help` و `scripts/verify-delegates.js`.
٤. تحديث الخطافات: فقط إن كان في المشروع الحالي مجلد `.maestro/`؛ يعيد تثبيت الخطافات لكل بيئة فيها خطافات MAESTRO مسبقًا. وإلا تُتخطّى.
٥. الإبلاغ عن تغيّر الإصدار: `maestro <old> -> <new>`.

أي خطوة تفشل توقف التشغيل برمز الخروج ١ وتذكر رقم الخطوة. والأمر `maestro unlink` يلغي ربط الخطوة الثانية.

### إلغاء التثبيت

أمر واحد يزيل المهارة وكل ما يتعلق بها. شغّله من طرفيتك أنت (داخل جلسة وكيل يرفض بالرمز `OWNER_TERMINAL_REQUIRED` ولا يغيّر شيئًا)، ويُفضَّل أن تشغّله داخل مشروع:

```bash
maestro uninstall --dry-run   # print the plan and the steps with "would"; changes nothing
maestro uninstall             # print the plan, ask for confirmation, then remove
maestro uninstall --yes       # no question (needed when there is no terminal)
```

يطبع أولًا الخطة: كل مشروع ستُزال خطافاته وكل مجلد سيُحذف. وبدون `--yes` يطلب التأكيد؛ وإن لم تكن هناك طرفية يرفض بالرمز `CONFIRMATION_REQUIRED` ولا يغيّر شيئًا. ثم ينفّذ خمس خطوات، سطرًا واحدًا لكل خطوة (`step N: <name>: ok|skipped|failed`):

١. الخطافات: يزيل خطافات MAESTRO من كل مشروع سجّله الأمر `maestro hooks install` (في الملف `~/.maestro/projects.json`) وما زال موجودًا، ومن المشروع الحالي أيضًا. أما مدخلات الخطافات الأخرى في تلك الإعدادات فتبقى كما هي.
٢. فك الربط: مثل `maestro unlink` تمامًا (يزيل الأمر العام `maestro`).
٣. المهارة: `npx -y skills remove maestro -g -y` إن كانت أداة skills هي التي ثبّتتها؛ وإلا يحذف مجلد المهارة بنفسه، لكن فقط إن كان المجلد يحوي `SKILL.md` فيه `name: maestro` والملف `bin/maestro.js` (وإلا يرفض بالرمز `NOT_A_MAESTRO_FOLDER` قبل أن يغيّر أي شيء). ولا يحذف أبدًا المجلد الرئيسي للمستخدم ولا جذر نظام الملفات.
٤. الإعدادات: يحذف `~/.maestro` (أي `MAESTRO_HOME`). والخيار `--keep-config` يُبقيه.
٥. بيانات المشروع: يبقى مجلد `.maestro/` في كل مشروع (الخطط والسجل والأدلة والأرشيفات). والخيار `--project-data` يحذف مجلد `.maestro/` للمشروع الحالي فقط.

أي خطوة تفشل توقف التشغيل برمز الخروج ١ ويذكر السطر الأخير رقم الخطوة (`maestro: uninstall stopped at step N`)؛ والتشغيل الكامل ينتهي بالسطر `maestro: uninstalled`.

### حل المشكلات

- الرسالة `maestro: command not found`: نفّذ الخطوة الثانية، أو افتح طرفية جديدة حتى يُعاد تحميل مسار النظام. وإن استمرت المشكلة فالمجلد الذي طبعه `maestro link` ليس ضمن مسار النظام: أضِفه إليه.
- الرسالة `use strict: command not found`: تثبيت قديم بلا سطر shebang الخاص بـ node. حدّث المهارة (شغّل `npx skills add Xenos-ink/MAESTRO-SKILL -g` مرة أخرى) ثم أعد الخطوة الثانية.
- تشغيل `maestro` يفتح الملف `bin/maestro.js` في محرّر (مثلًا VS Code) بدل أن يشغّله: الأمر رُبط من نسخة أقدم بلا سطر shebang الخاص بـ node، فصارت ملفات الربط (shims) التي كتبها npm تستدعي `maestro.js` مباشرة، فيفتحه ويندوز بالبرنامج المرتبط بامتداده. تحديث المجلد لا يعيد كتابة هذه الملفات، أما الربط من جديد فيعيدها. شغّل مرة واحدة `node ~/.agents/skills/maestro/bin/maestro.js link` (في PowerShell: `node $HOME\.agents\skills\maestro\bin\maestro.js link`، وبعد الاستنساخ اليدوي استخدم المجلد الذي استنسخت فيه)، ثم افتح طرفية جديدة وتحقّق بـ `maestro --version`. في هذه الحالة يعرض `maestro doctor` السطر `command: STALE` ومعه الإصلاح.
- الأمر `maestro update` يتوقف عند الخطوة الأولى: نسخة git فيها تغييرات محلية أو على فرع آخر لا يمكن تقديمها مباشرة (أصلحها بـ git ثم أعد التشغيل)؛ والمجلد الذي ليس نسخة git ولا مسجَّلًا في ملف قفل أداة skills يجب إعادة تثبيته (`npx skills add Xenos-ink/MAESTRO-SKILL -g`).
- الأمر `maestro update` يرفض بالرمز `OWNER_TERMINAL_REQUIRED`: شغّلته داخل جلسة وكيل. شغّله من طرفيتك أنت.
- الأمر `maestro` يفشل برسالة `Cannot find module ...\node_modules\maestro-skill\bin\maestro.js`: الأمر العام ما زال يشير إلى مجلد مهارة حُذف أو نُقل (مثلًا بعد `npx skills remove` بدون `maestro uninstall`). اربط من جديد من المجلد المثبَّت: `node $HOME\.agents\skills\maestro\bin\maestro.js link` في PowerShell، أو `node ~/.agents/skills/maestro/bin/maestro.js link` في bash. وفي PowerShell اكتب `$HOME` لا `~`، لأن node لا يفسّر `~` هناك.
- الوكيل يقول إن `-d` غير مفعّل مع أنك شغّلت `maestro -d` في طرفيتك: الأمر `maestro -d` في طرفيتك أنت يفعّل تفويض CLI للمشروع كله ويبقى مفعّلًا حتى تشغّل `maestro delegation native` في الطرفية نفسها. شخّص المسألة من جذر المشروع نفسه: الأمر `maestro status` يعرض الوضع ومن فعّله ومتى ويذكر الإعداد الذي يتجاهله، والأمر `maestro session` يطبع السجل. وإذا ذكر `maestro status` ملف `delegation.json` متجاهَلًا (أي أنه بلا حدث `DELEGATION_ENABLED` مطابق)، فشغّل `maestro -d` مرة أخرى من طرفيتك.
- الوكيل يقول إنه لا يملك أداة Agent (الوكيل الفرعي)، أو لا يستطيع التفويض أصلًا: هناك منسّق آخر مثبَّت في المشروع نفسه. قد يضيف `"Agent"` إلى `permissions.deny` في `.claude/settings.json`، ويثبّت حارسه الخاص. والأمر `maestro doctor` يطبع سطر `conflict:` لكل حالة. استخدم منسّقًا واحدًا لكل مشروع: أزل خطافات ذلك المنسّق وقاعدة المنع تلك من المشروع، أو اعمل مع `-d`.
- الأمر `maestro phase evidence` أو `maestro phase close` يرفض بـ `TESTS_CHANGED` بعد أن أضافت مهمة مُراجَعة (من المرحلة نفسها أو من مرحلة لاحقة) حالات إلى اختبار قبول عن قصد: سجّل البصمات من جديد بالأمر `maestro phase retest <NN> --by owner --note "<السبب>"`.
- الأمر `maestro audit verify` يعرض ملفات كتبها تشغيل CLI قديم ولم يسجّلها (تشغيل انتهى بـ timeout قبل الإصدار 0.5.0): `maestro audit attribute <path>... --run <run-id> --by owner --note "<السبب>"`. معرّف التشغيل موجود في `.maestro/evidence/<NN>/<task>/run*/dispatch.json`. وبدون `--run` تُسجَّل الملفات باسمك. التسجيل يغطي محتواها الحالي فقط، فأي تعديل لاحق يظهر من جديد.
- مهمة لا يمكن قبولها لأن عقدها نفسه خاطئ (مثلًا أمر تحقق مكتوب بعلامات تنصيص مفردة كما في bash، وهي لا يفهمها cmd.exe على Windows): `maestro task recontract <task-id> --contract <fixed.json> --by owner --note "<السبب>"`. يحافظ على معرّف المهمة والمنفّذ والنطاق (يمكنه تضييقه فقط)، ويحتفظ بالعقد القديم، ويمسح نتائج المراجعة حتى تُعاد. والعقود الجديدة التي فيها أوامر تحقق بعلامات مفردة تُرفض على Windows عند `task add`.
- أمر من أوامر maestro يرفض بـ `CONCURRENT_UPDATE`: أمر maestro آخر غيّر حالة المشروع أثناء تشغيله. لم يضِع شيء، شغّله مرة أخرى.
- الأمر `maestro link` يقول إن الحزمة العامة لا تشير إلى المجلد: تحقّق من `npm prefix -g`، ثم شغّل `maestro unlink` (أو `npm uninstall -g maestro-skill`) واربط من جديد من المجلد الذي تريده.

## البدء السريع

ابدأ بمعالج الإعداد لمرة واحدة: أول تشغيل للأمر `maestro` وحده (بأعلام أو بدونها) يفتح المعالج، والأمر `maestro -h` لا يثبّت الخطافات إلا بعد إتمامه. في طرفية تفاعلية يسألك `maestro` مرة واحدة عن الأداة الافتراضية. وبدون طرفية (داخل جلسة وكيل) يتوقف برمز الخروج ١ ويطبع الأمرين غير التفاعليين:

```bash
maestro config wizard --json
maestro config wizard --answer default-cli=<key>
```

المفتاح `<key>` أحد المحركات المعروضة، أو `none`. يعرض المعالج أدوات البرمجة المدعومة المثبتة فعلًا على جهازك فقط، ولا يسأل مرة ثانية أبدًا، والأمر `maestro config --reset-wizard` يعيد ضبطه.

ليس لـ OpenCode نموذج افتراضي، لذلك إذا اخترت `opencode` يسألك المعالج أيضًا عن النموذج (`provider/model` أو `provider/model#variant`). بدون طرفية أضفه إلى الإجابة، ويمكنك تغييره لاحقًا دون إعادة ضبط المعالج:

```bash
maestro config wizard --answer default-cli=opencode --model <provider/model>
maestro config model opencode <provider/model> [--variant <v>]
```

ولتشغيل واحد فقط: `maestro delegate --contract <file> --tier heavy --model <m> [--variant <v>]`. ومع تفعيل تفويض CLI (إعداد `-d` الخاص بك) ينفّذ ذلك التشغيل عبر منفّذ CLI، وبدونه يطبع الأمر بريفًا أصليًا. والوكيل لا يضيف `-d` بنفسه أبدًا.

بعد ذلك، في المشروع الذي تريد العمل عليه:

```bash
maestro init
maestro -h
maestro doctor
```

- الأمر `maestro init` ينشئ المجلد `.maestro/` في جذر المشروع.
- يعرض `maestro -ls` المضيفين واختصاراتهم، والمنفّذين المدعومين، وما اكتشفه على الجهاز والمنفّذ الافتراضي.
- بعد `maestro init` شغّل من طرفيتك `maestro -h -d -c` لتثبيت خطافات Codex وتفعيل التفويض للمشروع. اختر مع `-h` اختصارًا واحدًا من `-c` لـ Codex أو `-k` لـ Kimi أو `-a` لـ Antigravity أو `-z` لـ ZCode أو `-o` لـ OpenCode أو `-cl` لـ Claude Code.
- يضبط `maestro --cli kimi` المنفّذ الافتراضي لجميع مشاريع المستخدم دون تشغيل مهمة أو منح التفويض. يمكن الجمع بين الخيارات في `maestro -h -d -c --cli kimi`. يبقى خيار `--cli` بعد `delegate` خاصًا بمهمة واحدة.
- الأمر `maestro -h` يثبّت خطافات المشروع للبيئة الحالية (من المتغير `MAESTRO_HOST`، والافتراضي `claude-code`). ولبيئة أخرى استخدم `maestro hooks install --host <claude-code|codex|kimi-code|zcode|opencode|antigravity>`.
- الأمر `maestro doctor` يعرض حالة الخطافات لكل بيئة ويفحص الملفات المضمّنة.

أخيرًا اكتب في جلسة الوكيل `/maestro` أو `/maestro -d` أو `/maestro -h` ثم صف العمل المطلوب.

| الأمر | الأثر |
|---|---|
| `maestro` | تنسيق عبر الوكلاء الفرعيين الأصليين |
| `maestro -d` | المهام الثقيلة (كتابة الكود وإعادة الهيكلة وإصلاح الأخطاء والاختبارات) تذهب إلى أداة برمجة عبر سطر الأوامر؛ ومن طرفيتك يفعّل تفويض CLI للمشروع حتى تشغّل `maestro delegation native` |
| `maestro delegation native` | إيقاف تفويض CLI للمشروع (من طرفيتك) |
| `maestro -h` | تثبيت خطافات المشروع |
| `maestro -d -h` | الاثنان معًا |
| `maestro -h -d` | مثل السابق تمامًا، فالترتيب والتكرار لا يغيّران شيئًا |

للمراجعة العميقة للقراءة فقط اكتب `/maestro-review`: يثبت كل نتيجة أمام الشيفرة ويكتب المجلد `.maestro/review/<YYYYMMDD-HHMM>/` (ملف `INDEX.md`، وملف `F-NNN.md` لكل نتيجة، وملف `FIX-REQUEST.md`)، ثم يطلب منك تشغيل `/maestro` لإصلاح النتائج عبر البوابات المعتادة. ويتحقق `maestro findings check <dir>` من صلاحية هذا المجلد. والمجلد من مجلدات المشروع (project-level): يبقى في مكانه عند shelve المهمة أو resume، ويستثنيه `maestro init` من Git.

وللاختبار الشامل اكتب `/maestro-test`: يرسم خريطة الشيفرة، ويعطي كل نقطة قابلة للاختبار معرّفًا `S-NNN` وفئة واحدة (`Automated` أو `UI` أو `Manual`)، ويكتب الاختبارات الآلية الناقصة عبر دورة الحياة نفسها المبوَّبة والمفوَّضة والمراجَعة مراجعة مستقلة، ثم يشغّل سيناريوهات Automated وUI، ويكتب المجلد `.maestro/test/<YYYYMMDD-HHMM>/` (ملفات `TEST-PLAN.md` و`AUTOMATED.md` و`UI.md` و`MANUAL.md` و`REPORT.md`). ولكل سيناريو نتيجة متوقعة واحدة دقيقة مأخوذة من السلوك المقصود. ويتحقق `maestro testplan check .maestro/test/<stamp>/TEST-PLAN.md` من الخطة، ويرفض `TESTPLAN_INVALID` عند غياب حقل أو خروج الفئة عن الثلاث أو غموض النتيجة المتوقعة ("works" أو "ok" أو "passes"). والمجلد من مجلدات المشروع (project-level): يبقى في مكانه عند shelve المهمة أو resume، ويستثنيه `maestro init` من Git.

ولإعداد المعمارية اكتب `/maestro-setup`: يبني المصدر المرجعي للمعمارية في المجلد `.maestro/setup/` — مخططًا لمشروع جديد (Greenfield) أو تحليلًا لمشروع قائم (Brownfield)، والوثائق التسع المرقّمة (معمارية النظام، حزمة التقنيات، أنماط التصميم، بنية المشروع، طبقات المعمارية، التواصل والعقود، معايير الهندسة، القيود المعمارية، و`09-release-management.md` لإدارة الإصدارات واستراتيجية التوثيق واستراتيجية النشر) وقرارات المعمارية ADR — ويتحقق من الالتزام بها. وهذا المجلد من مجلدات المشروع (project-level) فلا ينتقل مع shelve أو resume، وهو الجزء الوحيد القابل للمشاركة في Git من `.maestro/`: فأمر `maestro setup init` يعدّل قواعد الاستثناء في Git فيُتتبَّع `.maestro/setup/`، أما سائر مجلدات `.maestro/` — ومنها مجلدا المشروع `review/` و`test/` — فخاصة ويستثنيها `maestro init` في `.git/info/exclude`. وأوامر `maestro setup` هي واجهته: `maestro setup init --mode greenfield` (أو `brownfield`) و`maestro setup check` و`maestro setup discover --task <domain>` و`maestro setup verify` و`maestro setup adr new|approve|list` و`maestro setup policy advisory|strict` و`maestro setup protection status|on|off`. وكل مهارات MAESTRO تكتشف `.maestro/setup/` بالأمر `maestro setup discover` قبل التخطيط أو المراجعة أو الاختبار، وتتوقف عند أي تعارض مع المعمارية بدل تجاوزه؛ وأي تغيير معماري يُسجَّل كقرار ADR جديد. والسياسة الافتراضية `advisory` (تحذيرات ولا تمنع شيئًا، ويُنصح بتشغيل `/maestro-setup` عند غياب المجلد)، أما `strict` فاختيارية وترفض `plan submit` و`phase start` و`delegate` بالرموز `ARCHITECTURE_MISSING` و`ARCHITECTURE_PENDING_ADR` وغيرها. وحماية `.maestro/setup/` مفعّلة افتراضيًا (`SETUP_PROTECTED`)، وأنت وحدك تشغّل `maestro setup protection on` أو `maestro setup protection off` من طرفيتك. ويحفظ المجلد إصداره الخاص لمجموعة الوثائق في الملف `SETUP-VERSION`: تعرض `maestro setup discover` و`maestro setup check` و`maestro status` و`maestro doctor` الحقلين `setup_version` و`setup_state`، وعندما يكون الإعداد قديمًا (outdated) يقترح الوكيل `/maestro-setup` لتحديثه في مكانه — تضيف الوثائق الناقصة فقط وتحدّث `INDEX.md` و`SETUP-VERSION` بلا `--force` (ويرفضه `maestro setup check` بالرمز `SETUP_OUTDATED`، ويرفضه مشروع `strict` بالرمز `ARCHITECTURE_OUTDATED`، أما الإعداد الأحدث من المهارة فيرفضه الرمز `SETUP_VERSION_NEWER` ويعني أن تحدّث MAESTRO).

العلم `-d` قرارك أنت، ويأتي في صورتين:

- من طرفيتك، الأمر `maestro -d` يفعّل تفويض CLI للمشروع كله: يكتب الملف `.maestro/project/delegation.json` ويبقى مفعّلًا في كل محادثة قادمة وفي كل جلسة (بما فيها الجلسات الأخرى وغير المتحقَّقة)، حتى تشغّل `maestro delegation native` في الطرفية نفسها.
- داخل جلسة الوكيل، الأمر `/maestro -d` يمنح تفويض CLI لهذه المحادثة فقط (`delegation: "cli"` و`set_by: "owner-chat"` مربوطان بـ`session_id` الخاص بها). تبدأ كل محادثة جديدة بالوضع `native`، أما ضغط المحادثة (compaction) فيبقي المنح كما هو.

المنح المخاطبية محفوظة لكل جلسة على حدة في `.maestro/session/grants.json`، فالجلسات المتوازية تحتفظ كلٌّ بمنحها: المنح يسري فقط على الجلسة التي استلمته، وترى الجلسة الأخرى المتحقَّقة الوضع `native` مع الرمز `GRANT_OTHER_SESSION`، أما الجلسة التي لا تستطيع البيئة تعريفها فترى `native` مع الرمز `GRANT_SESSION_UNVERIFIED`. ويتحقق سطر الأوامر من هوية الجلسة المستدعية عبر إثبات (attestation) قصير العمر يُستخدم مرة واحدة تحت `.maestro/session/attestations/` (لأمر CLI وحده). وإعداد طرفيتك يسري على كل جلسة.

الوكيل لا يفعّل `-d` ولا يعطّله أبدًا: ما دام تفويض CLI مطفأً فإن أمره `maestro -d` مرفوض بالرمز `OWNER_TERMINAL_REQUIRED` (أو `OWNER_ESCAPE` على البيئات التي لا يتحقق الحارس من علاماتها)، وأمر `maestro` المجرد من الوكيل لا يلغي إعدادك ولا منحة المحادثة. وللتحقق في أي وقت:

```bash
maestro status    # الوضع، ومن فعّله ومتى
maestro session   # يطبع السجل، مثلًا {"delegation": "cli", "set_by": "owner-terminal", "set_at": "..."}
```

وبدون `-d` لا تعمل أي أداة خارجية: مع الخطافات يرفض الحارس تشغيل أي محرك أو relay بالرمز `CLI_DELEGATION_DISABLED`.

### تبديل المهمّات

عندما توقف مهمّة في منتصفها لتعمل على شيء آخر في مجلد المشروع نفسه، ضع المهمّة كاملةً جانبًا بدل إعادة تسمية `.maestro/` أو حذفه:

```bash
maestro mission shelve <name> --by owner --note "<كلماتك أنت>"
maestro mission resume <name> --by owner --note "<كلماتك أنت>"
maestro mission list
```

ينقل `shelve` المهمّة كاملةً إلى `.maestro/shelves/<name>/` (مع بيان يحفظ الحالة والخطة وبصمة كل ملف) ويبدأ مهمّة جديدة، أما `resume` فيعيد المهمّة المُؤرشفة كما كانت بالضبط ويضع المهمّة الجارية في جانب. والمجلدات `.maestro/setup/` و`.maestro/review/` و`.maestro/test/` من مجلدات المشروع: لا تنتقل مع shelve أو resume وتبقى في مكانها. هذان الأمران للمالك وحده: داخل جلسة وكيل يرفضان بالرمز `OWNER_TERMINAL_REQUIRED`.

العلم `-h` يعني الخطافات دائمًا. المساعدة هي `maestro --help` أو `maestro help`. والعلم المجهول يُرفض برسالة واضحة. كل الأوامر في [references/cli.md](references/cli.md).

### المراقبة (Monitor)

`maestro monitor` يفتح عرضًا حيًا للقراءة فقط للمهمة في طرفيتك:

```bash
maestro monitor               # interactive view in a terminal; one snapshot when piped
maestro monitor --once        # one plain summary and exit
maestro monitor --json        # one JSON object, no ANSI, and exit
maestro monitor --interval 500
maestro monitor --no-mouse
maestro monitor -web          # loopback web monitor (alias: --web); --port <n>, --no-open
maestro monitor --help        # usage, keys, sources and limitations
```

يشغّل `maestro monitor -web` (أو `--web`) مراقب الويب التفاعلي على `127.0.0.1` فقط: الصفحة `/` و`/app.css` و`/app.js` و`/api/snapshot` (لقطة JSON حية من `readSnapshot` دون تخزين مؤقت). يحدد `--port <n>` منفذ الحلقة المحلية (`0..65535`، والافتراضي `0` لمنفذ حر)، ويتخطى `--no-open` فتح المتصفح، ويضبط `--interval <ms>` فترة الاستطلاع في العميل. كل استجابة تحمل سياسة CSP صارمة بلا `unsafe-inline`، ويُرفض ترويسة `Host` الغريبة بالرمز `403`، ويُقبل `GET`/`HEAD` فقط (`405` لغيرها)، والخادم لا يكتب أي ملف. ولا يجوز الجمع بين `-web` و`--once` أو `--json`.

العروض: Overview (`1`) و Agents (`2`) و Activity (`3`) و Files (`4`) و Plan (`5`) و Tasks (`6`) و Help (`?`). يتنقل `Tab` و`Shift-Tab` بينها، والأسهم تختار صفًا أو تمرّر مستندًا، و`Enter` يفتح التفاصيل، و`Esc` يرجع، و`r` يحدّث، و`space` يوقف ويستأنف، و`f` يبدّل متابعة أحدث نشاط، و`q` أو `Ctrl-C` يخرج ويعيد الطرفية إلى حالتها. ومع الفأرة انقر على تبويب أو صف أو زر في التذييل (`Refresh` و`Pause`/`Resume` و`Follow`/`Unfollow` و`Help` و`Back` و`Quit`)، وتُمرّر العجلة الجزء الذي تحت المؤشر؛ و`--no-mouse` يعطّل تتبع الفأرة.

يقرأ `.maestro/project/` (`state.json` و`phases.json` و`history.jsonl` و`delegation.json` و`PLAN.md` و`phases/PHASE-<NN>.md`)، والعقود والموجزات تحت `.maestro/evidence/`، والملف `.maestro/audit/changes.jsonl`، و`.maestro/session/` (`current.json` و`active-runs.json` و`monitor-events.jsonl`)، وسجلات التشغيل (`dispatch.json` و`result.json` و`events.jsonl`) تحت `.maestro/evidence/<phase>/<task>/run/`. وهو لا يكتب شيئًا، ولا يعرض أي رسالة أو استدلال أو وسيط أداة أو سطر أوامر أو قيمة بيئة أو رمز مميز، ويخفي النصوص الشبيهة بالبيانات السرية، ويُبقي كل مسار داخل المشروع، ويعرض الملفات الناقصة أو الجزئية أو التالفة كتحذيرات. وهو يبلّغ عمّا تقوله السجلات: في بيئة بلا خطافات لا يُسجَّل أي حدث أصلي، فالوكيل الغائب مجهول وليس خاملًا. `--interval <ms>` بين 250 و10000 (الافتراضي 1000)، و`NO_COLOR` أو `TERM=dumb` يعطّل الألوان، وخطأ الاستخدام يخرج بالرمز 2، وخارج المشروع يخرج بالرمز 1 ولا ينشئ أي ملف.

## ما الذي يُفرض

- حماية كود المنتج: عند تثبيت الخطافات تُمنع كتابة الوكيل الرئيسي خارج `.maestro/` قبل أن تحدث.
- توجيه التفويض: مع تفعيل `-d` تذهب كل مهمة برمجة (ميزات، إعادة هيكلة، إصلاح أخطاء، اختبارات ثقيلة) إلى أداة خارجية عبر `maestro delegate --tier heavy`؛ والوكيل لا يضيف علم `-d` بنفسه لأن أمره مرفوض ما دام تفويض CLI مطفأً. أما الوكلاء الفرعيون فيقتصر عملهم على التخطيط، ومراجعة ما أرجعه المنفّذ، والبحث في الويب، وجمع الأدلة، وكتابة الاختبارات الخفيفة. والأمر `maestro delegate` يرفض أي عقد غير ثقيل يكتب كودًا (`CLI_REQUIRED`). ومع الخطافات يرفض الحارس أيضًا:
  - تشغيل وكيل فرعي بلا بريف من مايسترو (`SUBAGENT_WITHOUT_BRIEF`)؛
  - كتابة وكيل فرعي لكود غير اختباري مع `-d` (`CLI_DELEGATION_REQUIRED`)؛
  - أي تشغيل مباشر لمحرك (`CLI_DIRECT_LAUNCH` مع `-d`، و`CLI_DELEGATION_DISABLED` بدونه).

  وبدون `-d` تعمل كل المهام على وكلاء فرعيين أصليين. وفي Claude Code وCodex عند تفعيل الخطافات تحمل كل رسالة منك سطر تذكير بالوضع الحالي.
- البوابات: لا عمل على كود المنتج قبل اعتماد الخطة وتجميدها، ولا مرحلة بلا اختبارات قبول على القرص، ولا تغيير للخطة بعد التجميد. والخطوة المرفوضة تنتهي برمز الخروج ٣.
- القبول بالدليل: تحفظ الأداة الفرق الفعلي وتشغّل أوامر التحقق بنفسها. ويجب أن يختلف المراجع عن المنفّذ. ولا تُقبل مهمة إلا إذا عادت من تفويض.
- نسبة التغييرات: الأمر `maestro audit verify` يعرض كل ملف تغيّر ولا يُنسب إلى منفّذ. والنتيجة النظيفة شرط لإغلاق المرحلة ودخول التدقيق النهائي والأرشفة.
- ضغط السياق: قبل الضغط تكتب الخطافات أرشيفًا للجلسة وتتحقق من بصمته. وفي بداية الجلسة التالية تُستعاد الجلسة من أحدث أرشيف سليم.
- إزالة الخطافات: الأمران `maestro hooks remove` و `maestro hooks restore` مرفوضان داخل جلسة وكيل. يشغّلهما المالك من طرفيته الخاصة.

## الحدود

- الخطافات ليست صندوق عزل. الحماية تقرأ نص الأوامر فقط. الكتابة عبر مفسّر مثل `node -e` أو `python -c` لا تُمنع، ويكشفها `maestro audit verify` بعد وقوعها.
- الإصدار 2.5.3 من Kimi Code لا يحمّل خطافات المشروع. في Kimi تحصل على العقيدة والأداة فقط، بلا حماية.
- بيئة ZCode لا تملك خطاف ما قبل الضغط. أرشيفها يُكتب عند التوقف، فالعمل الذي يتم بعد آخر توقف وقبل الضغط لا يدخل فيه.
- قرأ Codex CLI 0.178.0 الخطافات السبعة في مشروع اختبار موثوق. يتطلب تشغيلها موافقة مستقلة على الخطافات. اقتصر اختبار OpenCode على مستوى العقد.
- إضافة OpenCode تجريبية: حماية وتدقيق فقط، بلا أرشفة أو استعادة تلقائية.
- بوابة اعتماد الخطة تسجل كلماتك، لكنها لا تستطيع إثبات أن إنسانًا هو من وافق.

القائمة الكاملة في [references/prevention-layers.md](references/prevention-layers.md) و [references/integrity-limits.md](references/integrity-limits.md).

## بنية المشروع

المستودع:

```text
MAESTRO-SKILL/
├── SKILL.md            العقيدة التي يقرؤها الوكيل: الأدوار والقواعد ودورة الحياة
├── references/         تفاصيل العقيدة، موضوع واحد في كل ملف
├── templates/          قوالب PLAN و PHASE و QUESTIONS و CONTRACT و PHASE-REPORT و FINAL-REPORT
├── bin/maestro.js      نقطة دخول الأداة
├── lib/cli/            محلل الأعلام وسجل الأوامر ومعالج الإعداد
├── lib/core/           آلة الحالات والبوابات وسلسلة السجل والمراحل والمراجعة والتدقيق والأرشفة
├── lib/commands/       ملف واحد لكل أمر من أوامر maestro
├── lib/delegation/     المستويات ومصفوفة المحركات واكتشاف أدوات سطر الأوامر والتفويض إليها
├── lib/monitor/        اللقطة للقراءة فقط والواجهة التفاعلية خلف `maestro monitor`
├── hooks/core/         نقطة الدخول الوحيدة للخطافات والحماية ومعالج لكل حدث
├── hooks/adapters/     ملف README لكل بيئة
├── hooks/install.js    يكتب إعداد خطافات المشروع لبيئة ما
├── hooks/doctor.js     يعرض حالة الخطافات لكل بيئة
├── delegates/          نسخة مضمّنة من delegate-skills بالإصدار v0.5.0 متحقق من بصماتها: لا تعدّلها
├── scripts/            الملف run-tests.js يشغّل الاختبارات، والملف verify-delegates.js يفحص delegates/
├── tests/              الاختبارات، والمجلد tests/live/ فيه سجلات التشغيل الحي
├── package.json        مدخل الأمر و npm test، بلا اعتماديات
├── CHANGELOG.md        سجل الإصدارات
└── VERSION             رقم الإصدار
```

ما ينشئه `maestro init` في مشروعك:

```text
.maestro/
├── project/    الملفان state.json و history.jsonl، ولاحقًا GOAL.md و PLAN.md و QUESTIONS.md
│               و phases/ و phases.json و decisions.jsonl و memory.json و FINAL-REPORT.md
├── session/    سجل الجلسة الحالية وذاكرة الجلسة
├── evidence/   الموجزات والعقود والفروق وسجلات التحقق والتقارير، لكل مهمة
├── archive/    أرشيفات الجلسة المتحقق منها والمستخدمة في الاستعادة
├── audit/      أسطر النسبة وسجل الحماية ولقطة التهيئة
├── host/       سجلات تثبيت الخطافات ونسخة احتياطية من إعداد البيئة الأصلي
├── setup/      من مجلدات المشروع: المصدر المرجعي للمعمارية، والمجلد الوحيد القابل للمشاركة
├── review/     من مجلدات المشروع: نتائج /maestro-review و FIX-REQUEST.md، خاص
└── test/       من مجلدات المشروع: خطط /maestro-test وأدلتها وتقاريرها، خاص
```

الأمر `maestro init` لا يكتب إلا `state.json` و `history.jsonl` ولقطة التدقيق، وتظهر المجلدات والملفات الأخرى مع تقدم دورة الحياة والمهارات المرافقة. ويضيف أيضًا كل مجلد `.maestro` خاص (`project/` و`session/` و`evidence/` و`archive/` و`audit/` و`host/` و`shelves/` و`review/` و`test/`) إلى `.git/info/exclude`؛ ويبقى `.maestro/setup/` وحده قابلًا للمشاركة، ومجلدات المشروع الثلاثة (`setup/` و`review/` و`test/`) لا تنتقل مع shelve أو resume.

## الاختبارات

```bash
npm test
```

يشغّل هذا الأمر الاختبارات بأداة الاختبار المدمجة في Node. وسجل التشغيل الحي على Claude Code موجود في [tests/live/](tests/live/).

## التحقق

كل معيار نجاح في الهدف المعتمد، مع ملفات الاختبار التي تثبته.

| المعيار | ما يُثبت | ملفات الاختبار |
|---|---|---|
| الأعلام (Flags) | الترتيب والتكرار لا يغيّران السلوك، والعلم المجهول يُرفض برسالة واضحة، والترتيبان يثبّتان خطافات متطابقة | `args.test.js` و `router.test.js` و `install.test.js` |
| معالج الإعداد (Wizard) | يعمل مرة واحدة، ويعرض المثبت فعلًا فقط، والتشغيل الثاني لا يسأل، وصنف الأمان مستقل عن الاختيار | `wizard.test.js` |
| التخطيط (Planning) | تفويض التنفيذ قبل اعتماد الخطة يُرفض، وكتابة الوكيل الفرعي أثناء التخطيط تُمنع، والاعتماد يحتاج صفر أسئلة مفتوحة | `dispatch.test.js` و `guard.test.js` و `plan-gate.test.js` |
| الأسئلة (Questions) | لكل سؤال سبب وثلاثة خيارات بمزايا وعيوب وخانة مخصصة، والسؤال المحسوم لا يُعاد | `questions.test.js` |
| المراحل (Phases) | المرحلة لا تُغلق دون أدلة تحقق مسجلة حتى لو اكتملت كل المهام، واختبارات القبول موجودة قبل البدء | `phases.test.js` |
| التفويض (Delegation) | العقد الناقص يُرفض، وفشل أداة سطر الأوامر يظهر ولا يُبتلع | `contract.test.js` و `dispatch.test.js` و `tiers.test.js` |
| المراجعة (Review) | لا قبول دون الفرق الفعلي وتحقق يشغّله الوكيل الرئيسي ومراجعة مستقلة، والمراجع لا يكون هو المنفّذ | `review.test.js` |
| الذاكرة (Memory) | محاكاة الضغط ثم الاستعادة تعيد البنود التسعة مطابقة، مع النطاقات والترقية | `archive.test.js` و `hook-events.test.js` و `memory.test.js` |
| الخطافات (Hooks) | خطاف ما قبل الضغط يكتب الأرشيف ويتحقق من بصمته، وفشل الكتابة يُبلَّغ | `hook-events.test.js` و `archive.test.js` و `install.test.js` |
| السجل (History) | كل انتقال حالة يضيف سطرًا في السجل، والانتقال غير المسموح يُرفض، والتعديل اليدوي للحالة أو السجل يُكتشف (لا الكود الذي يعيد حساب البصمات) | `state.test.js` |
| الأمان (Security) | كتابة الوكيل الرئيسي على ملف منتج تُمنع، وعلى `.maestro/` تُسمح، والتغييرات غير المنسوبة تُعرض | `guard.test.js` و `audit.test.js` |
| السياق (Context) | مخرجات المنفذين تُحفظ في ملفات ولا يدخل السياق إلا ملخص ومراجع | `dispatch.test.js` و `evidence.test.js` |
| المراقبة (Monitor) | اللقطة للقراءة فقط والتنقية واحتواء المسارات وواجهة لوحة المفاتيح والفأرة واستعادة الطرفية | `tests/acceptance/monitor.test.js` و `tests/monitor-data.test.js` و `tests/monitor-tui.test.js` و `tests/monitor-hooks.test.js` |

## الشكر والمصادر

- التفويض عبر سطر الأوامر يستخدم نسخة مثبتة ومتحققًا من بصماتها من [delegate-skills](https://github.com/amElnagdy/delegate-skills) (رخصة MIT، حقوق النشر (c) 2026 Ahmed Mohammed / amElnagdy؛ انظر [delegates/LICENSE](delegates/LICENSE)).
- قواعد العمل تتبع [andrej-karpathy-skills](https://github.com/forrestchang/andrej-karpathy-skills) لـ forrestchang (رخصة MIT، بحسب README الخاص بها).

التفاصيل في [references/lineage.md](references/lineage.md).

## الترخيص

رخصة MIT، حقوق النشر (c) 2026 Ali Nasser. انظر [LICENSE](LICENSE).
