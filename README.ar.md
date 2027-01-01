<div dir="rtl">

# مايسترو (MAESTRO)

[English](README.md) · [البدء السريع](#البدء-السريع) · [المراقبة](#المراقبة) · [مرجع الأوامر](references/cli.md)

مايسترو مهارة تضيفها إلى مساعدك البرمجي، ومعها أداة تعمل من الطرفية. تصف التغيير الذي تريده وتراجع الخطة، ثم يوزّع المساعد الرئيسي العمل على وكلاء آخرين. قبل قبول النتيجة، يفحص التعديلات ويشغّل الاختبارات المتفق عليها ويطلب مراجعة مستقلة من وكيل آخر.

لنفترض أنك تريد إضافة زر **تصدير الطلبات إلى ملف CSV**. هل يشمل الملف كل الطلبات المطابقة للفلاتر أم الصفوف الظاهرة في الصفحة الحالية فقط؟ يسجّل مايسترو أسئلة كهذه في `QUESTIONS.md` حتى تحسمها قبل بدء البرمجة.

## البدء السريع

تحتاج إلى **Node.js بإصدار 18 أو أحدث** و**Git** ومساعد برمجي يدعم المهارات والوكلاء الفرعيين. نفّذ الخطوتين الأولى والثانية في الطرفية.

**١. ثبّت المهارة واربط أمر التشغيل.** في هذا المثال نثبّتها لكل مشاريعك. إذا ظهرت قائمة للاختيار، اختر `maestro` وبيئة البرمجة التي تستخدمها.

<div dir="ltr">

```bash
npx skills add Xenos-ink/MAESTRO-SKILL -g
node ~/.agents/skills/maestro/bin/maestro.js link
maestro --version
```

</div>

في PowerShell، استبدل السطر الثاني بالأمر `node "$HOME\.agents\skills\maestro\bin\maestro.js" link`. إذا استنسخت المستودع يدويًا، شغّل `node bin/maestro.js link` من مجلده.

**٢. افتح المجلد الرئيسي لمشروعك.** عند التشغيل الأول، يسألك مايسترو عن أداة البرمجة الافتراضية. اختر `none` إذا أردت البدء بالوكلاء المتاحين داخل بيئتك.

<div dir="ltr">

```bash
maestro
maestro init
maestro doctor
```

</div>

ينشئ الأمر `maestro init` مجلد `.maestro/` داخل المشروع. تخطَّ هذا الأمر إذا سبق أن هيّأت المشروع. لتسجيل نشاط الوكلاء وتطبيق قيود الكتابة، يمكنك تثبيت الخطافات (Hooks) بالأمر `maestro -h -c` في Codex أو `maestro -h -cl` في Claude Code.

**٣. اكتب طلبك في المحادثة.** إذا كان مشروعك يحتوي على صفحة طلبات، جرّب هذا المثال.

<div dir="ltr">

```text
/maestro أضف زرًا لتصدير الطلبات إلى ملف CSV مع مراعاة الفلاتر الحالية.
اعرض عليّ الخطة واشرح كيف ستختبر التصدير عندما تكون النتائج فارغة.
```

</div>

أجب عن الأسئلة المفتوحة وراجع الخطة في `PLAN.md`. بعد موافقتك، يثبّت مايسترو الخطة ويوزّع المهام. يمكنك معرفة الخطوة الحالية في أي وقت بالأمر `maestro status`.

## المراقبة

افتح نافذة طرفية ثانية في مجلد المشروع نفسه. الواجهتان للقراءة فقط، واللقطتان تعرضان بيانات تجريبية من مشروع الطلبات `orders-app`.

### من الطرفية

<div dir="ltr">

```bash
maestro monitor
```

</div>

اكتمل العمل على الفلاتر وتنسيق ملف التصدير، والعمل جارٍ الآن على زر التنزيل. على اليمين تظهر آخر التعديلات على الزر وملف اختبار النتائج الفارغة.

![شاشة الطرفية تعرض مرحلتين مكتملتين والوكلاء النشطين وآخر الملفات التي تغيّرت](docs/images/monitor-cli.png)

اضغط `4` لعرض الملفات أو `6` لعرض المهام. اختر صفًا بالأسهم واضغط `Enter` لعرض التفاصيل، ثم `Esc` للرجوع أو `q` للخروج. إذا أردت ملخصًا واحدًا، استخدم `maestro monitor --once` أو `maestro monitor --json`.

### من المتصفح

<div dir="ltr">

```bash
maestro monitor -web
```

</div>

اختر وكيلًا من القائمة لتعرف مهمته والمرحلة التي يعمل عليها. في الصورة، يتولى Codex مهمة التنزيل في المرحلة الثالثة، وما زالت اختبارات المتصفح في المرحلة الرابعة بانتظار البدء.

![واجهة الويب تعرض مراحل تصدير الطلبات وتفاصيل مهمة التنزيل المحددة على اليمين](docs/images/monitor-web.png)

تعمل الواجهة محليًا على `127.0.0.1` فقط. استخدم `maestro monitor --web --no-open` لطباعة الرابط من دون فتح المتصفح، واضغط `Ctrl+C` في الطرفية لإيقاف الخادم.

تعتمد الشاشة على النشاط المسجّل. إذا لم تكن الخطافات مفعّلة في بيئتك، فقد لا يظهر بعض الوكلاء حتى لو كانوا يعملون.

## متى تستخدم التفويض الخارجي؟

يعمل مايسترو افتراضيًا مع وكلاء بيئتك. التفويض الخارجي (`-d`) **للطرفية فقط** (أُلغي منح `/maestro -d` من داخل المحادثة)؛ شغّل هذه الأوامر من طرفيتك أنت للتحكم في الوضع أو تعليق الحارس مؤقتًا.

| أين تكتب الأمر؟ | الأمر | ما الذي يتغيّر؟ |
| --- | --- | --- |
| في طرفيتك | `maestro -d` | يُفعَّل التفويض الخارجي لكل جلسات المشروع، بما فيها الجلسات الجديدة. |
| في طرفيتك | `maestro delegation native` | يُلغى التفويض الخارجي على مستوى المشروع. |
| في طرفيتك | `maestro effort <low\|medium\|high\|max> [--global]` | يضبط مستوى MAESTRO Effort للمشروع (أو عالميًا)؛ ويُقرأ بالأمر `maestro effort [status]` |
| في طرفيتك | `maestro guard pause [--note "..."]` | يعلّق قيود كتابة الكود والتفويض مؤقتًا لتعديل صغير مستقل. |
| في طرفيتك | `maestro guard resume [--note "..."]` | يعيد تفعيل الحارس وينسب تعديلات فترة التعليق إلى `owner`. |

يتحكم **MAESTRO Effort** في وتيرة المراجعة المستقلة مع إبقاء التحقق الآلي (`diff`/`verify`) وحارس `PreToolUse` وتجميد الخطة والتدقيق النهائي (`final_audit`) صارمة في كل المستويات. الافتراضي هو `medium`، والمستويات هي: `low` (تدقيق نهائي قبل التسليم فقط)، `medium` (لكل مجموعة `## Review group` أو لكل مرحلة)، `high` (لكل مرحلة)، و`max` (لكل مهمة). يُضبط من طرفيتك بالأمر `maestro effort <level>` (للمشروع، ويُحفظ عبر `shelve`/`resume`) أو مع `--global`.

يعرض `maestro -ls` البيئات والأدوات المدعومة، ويبيّن `maestro status` (و`maestro guard status`) وضع التفويض ومستوى الجهد وحالة الحارس الحالية.

## المهارات المرافقة

| ما تكتبه في المحادثة | متى تستخدمه؟ |
| --- | --- |
| `/maestro-review` | لمراجعة الكود والاطلاع على المشكلات قبل أن تقرر ما تريد إصلاحه. |
| `/maestro-test` | لتحديد الاختبارات الناقصة وفصل الاختبارات الآلية عن اختبارات الواجهة والفحوص اليدوية. |
| `/maestro-setup` | لتوثيق بنية مشروع قائم أو التخطيط لبنية مشروع جديد. |

يحفظ مايسترو تسع وثائق معمارية في `.maestro/setup/`، منها `09-release-management.md` لإدارة الإصدارات. يمكنك مشاركة هذا المجلد مع فريقك عبر Git. يعرض الوضع الافتراضي `advisory` تحذيرات، بينما قد يمنع الوضع `strict` اعتماد خطوات في الخطة أو تفويض مهمة عند وجود قيود لم تُحل.

إذا أظهر `maestro setup discover` أن الإعداد قديم (`outdated`)، اكتب `/maestro-setup` في المحادثة. يضيف مايسترو الوثائق الناقصة ويحدّث الفهرس ورقم الإصدار مع الاحتفاظ بوثائقك الحالية.

## التعلّم

يتذكّر مايسترو الأخطاء التي تحقّق منها والتصحيحات التي نجحت، ثم يعيد الدروس المناسبة قبل المهام اللاحقة حتى لا يتكرر الخطأ نفسه. لا يحفظ المحادثات ولا السجلات الخام؛ كل درس مدخل قصير منقّح بالإنجليزية مع بصمات للأدلة. يحتفظ المشروع والسجل العام بتاريخين محليين منفصلين، وتُخزَّن نصوص الدروس بالإنجليزية فقط، بينما يفهم البحث الاستعلامات العربية والإنجليزية.

### سجلّان منفصلان

- **تعلّم المشروع** داخل المشروع في `.maestro/learning/`.
- **التعلّم العام** في مجلد إعداداتك `~/.maestro/learning/` (أو `$MAESTRO_HOME/learning/` إن ضبطت المتغير). لا يصل درس من مشروعك إلى السجل العام إلا بعد أن توافق أنت صراحةً على مقترح من طرفيتك.

يبقى السجلان في مكانهما عند تعليق المهمة أو أرشفتها أو استعادتها أو تحديث المهارة أو إعادة ربطها.

### البحث من الطرفية

للبحث المباشر في الدروس، شغّل من داخل مشروع مهيّأ بـ `maestro init`:

<div dir="ltr">

```bash
maestro learning search "retry failed rename"
maestro learning search "فشل إعادة تسمية الملف بسبب القفل" --stage verification --limit 3
```

</div>

يعيد البحث ثلاث نتائج افتراضيًا (وخمسًا كحد أقصى) مع مصدر كل نتيجة وشروطها وحدودها. تُعرض النصائح كنص محدود ولا يُنفَّذ منها شيء تلقائيًا. أضف `--json` قبل `learning` إن أردت النتيجة بصيغة يقرأها برنامج آخر.

### تفعيل MCP في بيئتك

أضف خادمًا محليًا باسم `maestro` يشغّل الأمر `maestro mcp`، ثم أعد تشغيل البيئة أو افتح جلسة جديدة. اختر القسم المناسب لبيئتك:

**Claude Code** — من جذر المشروع:

<div dir="ltr">

```bash
claude mcp add --scope project maestro -- maestro mcp
```

</div>

**Codex** — أضف إلى `~/.codex/config.toml`:

<div dir="ltr">

```toml
[mcp_servers.maestro]
command = "maestro"
args = ["mcp"]
```

</div>

**Kimi Code** — أضف إلى `~/.kimi-code/mcp.json`:

<div dir="ltr">

```json
{
  "mcpServers": {
    "maestro": { "command": "maestro", "args": ["mcp"] }
  }
}
```

</div>

**OpenCode** — أضف إلى `opencode.json` (في المشروع أو في إعداداتك العامة):

<div dir="ltr">

```json
{
  "mcp": {
    "maestro": { "type": "local", "command": ["maestro", "mcp"], "enabled": true }
  }
}
```

</div>

على Windows، إذا لم تستطع البيئة تشغيل الأمر `maestro` مباشرةً، استعمل `cmd /c maestro mcp` بدلًا منه (مثلًا `command = "cmd"` و`args = ["/c", "maestro", "mcp"]` في Codex)، أو اجعل `command` هو `node` ومرّر المسار الكامل لملف `bin/maestro.js` داخل مجلد المهارة المثبَّت ثم كلمة `mcp`.

وأي بيئة أخرى تدعم MCP تتبع النمط نفسه: خادم محلي عبر stdio أمره `maestro` ووسيطه `mcp`. راجع [دليل التشغيل بالعربية والإنجليزية](references/learning.md) للصلاحيات ومراجعة المالك والنسخ الاحتياطي والاسترداد.

## مراجع وتفاصيل إضافية

[كل الأوامر](references/cli.md) · [عقود المهام](references/contract.md) · [خطوات المراجعة](references/review-gate.md) · [دعم الخطافات](references/hooks.md) · [سجل الإصدارات](CHANGELOG.md)

<details>
<summary>التثبيت اليدوي وربط المهارات</summary>

### التثبيت لمشروع واحد

شغّل الأمر التالي من المجلد الرئيسي للمشروع، ثم اربط أمر التشغيل من مجلد المهارة الذي أنشأه المثبّت.

<div dir="ltr">

```bash
npx skills add Xenos-ink/MAESTRO-SKILL
```

</div>

### التثبيت اليدوي

استنسخ المستودع داخل مجلد المهارات في بيئتك، في مجلد اسمه `maestro`:

<div dir="ltr">

```bash
# في Claude Code لكل المشاريع (ماك ولينكس و Git Bash)
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git ~/.claude/skills/maestro
# في Claude Code لمشروع واحد (شغّله في جذر المشروع)
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git .claude/skills/maestro
# في Kimi Code
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git ~/.kimi-code/skills/maestro
```

</div>

<div dir="ltr">

```powershell
# في Claude Code لكل المشاريع (PowerShell على ويندوز)
git clone https://github.com/Xenos-ink/MAESTRO-SKILL.git "$HOME\.claude\skills\maestro"
```

</div>

في Codex و OpenCode و ZCode: استنسخه داخل مجلد المهارات في البيئة إن وُجد. وإلا فاطلب من الوكيل أن يقرأ ملف `SKILL.md` من المجلد الذي استنسخته. راجع حدود دعم كل بيئة أدناه.

### ربط أمر التشغيل

تثبيت المهارة ينسخ المجلد فقط، ولا تضيف `maestro` إلى مسار النظام (PATH). يكفي أمر واحد تشغّله من طرفيتك أنت على مجلد المهارة المثبَّت.

بعد `npx skills add ... -g` اربط من المجلد `~/.agents/skills/maestro`. هناك تحفظ أداة skills النسخة الأصلية، ومجلدات البيئات مثل `~/.claude/skills/maestro` تشير إليها. وهو موجود أيًّا كانت البيئات التي اخترتها، وهو المجلد الذي يحدّثه `npx skills update`:

<div dir="ltr">

```bash
node ~/.agents/skills/maestro/bin/maestro.js link
```

</div>

<div dir="ltr">

```powershell
node $HOME\.agents\skills\maestro\bin\maestro.js link
```

</div>

وبعد الاستنساخ اليدوي اربط من المجلد الذي استنسخت فيه، مثلًا:

<div dir="ltr">

```bash
node ~/.claude/skills/maestro/bin/maestro.js link
```

</div>

الأمر `maestro link` يشغّل `npm link` داخل مجلد المهارة: فيصبح الأمر العام `maestro` رابطًا رمزيًا إلى ذلك المجلد، فيشغّل دائمًا الشيفرة الحالية فيه. ثم يتحقق من الرابط ويطبع مجلد npm الذي استقبل الأمر، ويجب أن يكون هذا المجلد ضمن مسار النظام (وهو كذلك عادةً). وتشغيل `npm link` بنفسك داخل المجلد، أو `npm install -g <skill folder>`، يؤدي النتيجة نفسها. في التثبيت لمشروع واحد يكون المجلد هو `.claude/skills/maestro` داخل المشروع، ولبيئة أخرى استخدم المجلد الذي ثبّتّ فيه المهارة. هذه الخطوة لا تحتاج اتصالًا بالشبكة ولا تضيف أي اعتماديات.

وينسخ `maestro link` أيضًا كل مهارة مستقلة داخل مجلد المهارة إلى جوار `maestro` في مجلدات المهارات نفسها — `/maestro-review` و`/maestro-test` و`/maestro-setup` — كرابط junction على ويندوز، أو رابط رمزي في الأنظمة الأخرى، أو نسخة حين تُرفض الروابط. ولا يحذف `maestro unlink` إلا ما أنشأه MAESTRO، ويعرض `maestro doctor` حالتها. وتسجّل النسخة ما نُسخ منها، فيحدّث التحديث النسخة التي لم تلمسها، ويُبقي `maestro unlink` أي ملف أضفته أو غيّرته داخلها ويعرض ما أبقاه.

للتحقق:

<div dir="ltr">

```bash
maestro --version
maestro --help
```

</div>

وهذه الصيغة تعمل دائمًا حتى بدون مسار النظام: `node ~/.agents/skills/maestro/bin/maestro.js <command>` (أو المجلد الذي استنسخت فيه). والمهارة تقبل الطريقتين. الخطافات المثبتة تستدعي مجلد المهارة بمساره الكامل، فإذا نقلت المجلد أو أعدت تثبيته فأعد تشغيل `maestro -h` في كل مشروع. والأمر `maestro unlink` يزيل الأمر العام مرة أخرى.

لتشغيل الاختبارات داخل مجلد المهارة (لا يوجد شيء يلزم تثبيته قبلها):

<div dir="ltr">

```bash
cd ~/.claude/skills/maestro
npm test
```

</div>

</details>

<details>
<summary>التحديث وإلغاء التثبيت وحل المشكلات</summary>

### التحديث

أمر واحد تشغّله من طرفيتك أنت، لا داخل جلسة وكيل أبدًا (فهناك يرفض بالرمز `OWNER_TERMINAL_REQUIRED` ولا يغيّر شيئًا). شغّله داخل مشروع ليُحدِّث خطافات ذلك المشروع أيضًا:

<div dir="ltr">

```bash
maestro update            # update, relink, verify, refresh hooks, report
maestro update --dry-run  # print what each step would do; changes nothing
```

</div>

ينفّذ خمس خطوات ويطبع سطرًا واحدًا لكل خطوة (`step N: <name>: ok|skipped|failed`):

١. تحديث مجلد المهارة: `git pull --ff-only` إن كان المجلد نسخة git مستنسخة (التثبيت اليدوي)، وإلا `npx -y skills update maestro -g -y` إن كانت أداة skills هي التي ثبّتته. وإن لم ينطبق أيّ منهما تفشل الخطوة وتذكر أمر إعادة التثبيت.
٢. الربط: مثل `maestro link` تمامًا.
٣. التحقق: يجب أن ينجح كلٌّ من `maestro --help` و `scripts/verify-delegates.js`.
٤. تحديث الخطافات: فقط إن كان في المشروع الحالي مجلد `.maestro/`؛ يعيد تثبيت الخطافات لكل بيئة فيها خطافات MAESTRO مسبقًا. وإلا تُتخطّى.
٥. الإبلاغ عن تغيّر الإصدار: `maestro <old> -> <new>`.

أي خطوة تفشل توقف التشغيل برمز الخروج ١ وتذكر رقم الخطوة. والأمر `maestro unlink` يلغي ربط الخطوة الثانية.

### إلغاء التثبيت

أمر واحد يزيل المهارة وكل ما يتعلق بها. شغّله من طرفيتك أنت (داخل جلسة وكيل يرفض بالرمز `OWNER_TERMINAL_REQUIRED` ولا يغيّر شيئًا)، ويُفضَّل أن تشغّله داخل مشروع:

<div dir="ltr">

```bash
maestro uninstall --dry-run   # print the plan and the steps with "would"; changes nothing
maestro uninstall             # print the plan, ask for confirmation, then remove
maestro uninstall --yes       # no question (needed when there is no terminal)
```

</div>

يطبع أولًا الخطة: كل مشروع ستُزال خطافاته وكل مجلد سيُحذف. وبدون `--yes` يطلب التأكيد؛ وإن لم تكن هناك طرفية يرفض بالرمز `CONFIRMATION_REQUIRED` ولا يغيّر شيئًا. ثم ينفّذ خمس خطوات، سطرًا واحدًا لكل خطوة (`step N: <name>: ok|skipped|failed`):

١. الخطافات: يزيل خطافات MAESTRO من كل مشروع سجّله الأمر `maestro hooks install` (في الملف `~/.maestro/projects.json`) وما زال موجودًا، ومن المشروع الحالي أيضًا. أما مدخلات الخطافات الأخرى في تلك الإعدادات فتبقى كما هي.
٢. فك الربط: مثل `maestro unlink` تمامًا (يزيل الأمر العام `maestro`).
٣. المهارة: `npx -y skills remove maestro -g -y` إن كانت أداة skills هي التي ثبّتتها؛ وإلا يحذف مجلد المهارة بنفسه، لكن فقط إن كان المجلد يحوي `SKILL.md` فيه `name: maestro` والملف `bin/maestro.js` (وإلا يرفض بالرمز `NOT_A_MAESTRO_FOLDER` قبل أن يغيّر أي شيء). ولا يحذف أبدًا المجلد الرئيسي للمستخدم ولا جذر نظام الملفات.
٤. الإعدادات: يحذف `~/.maestro` (أي `MAESTRO_HOME`). والخيار `--keep-config` يُبقيه.
٥. بيانات المشروع: يبقى مجلد `.maestro/` في كل مشروع (الخطط والسجل والأدلة والأرشيفات). والخيار `--project-data` يحذف مجلد `.maestro/` للمشروع الحالي فقط.

أي خطوة تفشل توقف التشغيل برمز الخروج ١ ويذكر السطر الأخير رقم الخطوة (`maestro: uninstall stopped at step N`)؛ والتشغيل الكامل ينتهي بالسطر `maestro: uninstalled`.

### حل المشكلات

- الرسالة `maestro: command not found`: أعد ربط أمر التشغيل، أو افتح طرفية جديدة حتى يُعاد تحميل مسار النظام. وإن استمرت المشكلة فالمجلد الذي طبعه `maestro link` ليس ضمن مسار النظام: أضِفه إليه.
- الرسالة `use strict: command not found`: تثبيت قديم بلا سطر shebang الخاص بـ node. حدّث المهارة (شغّل `npx skills add Xenos-ink/MAESTRO-SKILL -g` مرة أخرى) ثم أعد ربط أمر التشغيل.
- تشغيل `maestro` يفتح الملف `bin/maestro.js` في محرّر (مثلًا VS Code) بدل أن يشغّله: الأمر رُبط من نسخة أقدم بلا سطر shebang الخاص بـ node، فصارت ملفات الربط (shims) التي كتبها npm تستدعي `maestro.js` مباشرة، فيفتحه ويندوز بالبرنامج المرتبط بامتداده. تحديث المجلد لا يعيد كتابة هذه الملفات، أما الربط من جديد فيعيدها. شغّل مرة واحدة `node ~/.agents/skills/maestro/bin/maestro.js link` (في PowerShell: `node $HOME\.agents\skills\maestro\bin\maestro.js link`، وبعد الاستنساخ اليدوي استخدم المجلد الذي استنسخت فيه)، ثم افتح طرفية جديدة وتحقّق بـ `maestro --version`. في هذه الحالة يعرض `maestro doctor` السطر `command: STALE` ومعه الإصلاح.
- الأمر `maestro update` يتوقف عند الخطوة الأولى: نسخة git فيها تغييرات محلية أو على فرع آخر لا يمكن تقديمها مباشرة (أصلحها بـ git ثم أعد التشغيل)؛ والمجلد الذي ليس نسخة git ولا مسجَّلًا في ملف قفل أداة skills يجب إعادة تثبيته (`npx skills add Xenos-ink/MAESTRO-SKILL -g`).
- الأمر `maestro update` يرفض بالرمز `OWNER_TERMINAL_REQUIRED`: شغّلته داخل جلسة وكيل. شغّله من طرفيتك أنت.
- الأمر `maestro` يفشل برسالة `Cannot find module ...\node_modules\maestro-skill\bin\maestro.js`: الأمر العام ما زال يشير إلى مجلد مهارة حُذف أو نُقل (مثلًا بعد `npx skills remove` بدون `maestro uninstall`). اربط من جديد من المجلد المثبَّت: `node $HOME\.agents\skills\maestro\bin\maestro.js link` في PowerShell، أو `node ~/.agents/skills/maestro/bin/maestro.js link` في bash. وفي PowerShell اكتب `$HOME` لا `~`، لأن node لا يفسّر `~` هناك.
- الوكيل يقول إن `-d` غير مفعّل مع أنك شغّلت `maestro -d` في طرفيتك: الأمر `maestro -d` في طرفيتك أنت يفعّل تفويض CLI للمشروع كله ويبقى مفعّلًا حتى تشغّل `maestro delegation native` في الطرفية نفسها. شخّص المسألة من جذر المشروع نفسه: الأمر `maestro status` يعرض الوضع ومن فعّله ومتى ويذكر الإعداد الذي يتجاهله، والأمر `maestro session` يطبع السجل. وإذا ذكر `maestro status` ملف `delegation.json` متجاهَلًا (أي أنه بلا حدث `DELEGATION_ENABLED` مطابق)، فشغّل `maestro -d` مرة أخرى من طرفيتك.
- الوكيل يقول إنه لا يملك أداة Agent (الوكيل الفرعي)، أو لا يستطيع التفويض أصلًا: هناك منسّق آخر مثبَّت في المشروع نفسه. قد يضيف `"Agent"` إلى `permissions.deny` في `.claude/settings.json`، ويثبّت حارسه الخاص. والأمر `maestro doctor` يطبع سطر `conflict:` لكل حالة. استخدم منسّقًا واحدًا لكل مشروع: أزل خطافات ذلك المنسّق وقاعدة المنع تلك من المشروع، أو اعمل مع `-d`.
- الأمر `maestro phase evidence` أو `maestro phase close` يرفض بـ `TESTS_CHANGED` بعد أن أضافت مهمة مُراجَعة (من المرحلة نفسها أو من مرحلة لاحقة) حالات إلى اختبار قبول عن قصد: سجّل البصمات من جديد بالأمر `maestro phase retest <NN> --by owner --note "<السبب>"`.
- الأمر `maestro audit verify` يعرض ملفات كتبها تشغيل CLI قديم ولم يسجّلها (تشغيل انتهى بـ timeout قبل الإصدار 0.5.0): `maestro audit attribute <path>... --run <run-id> --by owner --note "<السبب>"`. معرّف التشغيل موجود في `.maestro/evidence/<NN>/<task>/run*/dispatch.json`. وبدون `--run` تُسجَّل الملفات باسمك. التسجيل يغطي محتواها الحالي فقط، فأي تعديل لاحق يظهر من جديد.
- مهمة لا يمكن قبولها لأن عقدها نفسه خاطئ (مثلًا أمر تحقق مكتوب بعلامات تنصيص مفردة كما في bash، وهي لا يفهمها cmd.exe على Windows): `maestro task recontract <task-id> --contract <fixed.json> --by owner --note "<السبب>"`. يحافظ على معرّف المهمة والمنفّذ والنطاق (يمكنه تضييقه فقط أو إضافة المسارات المعلَّمة مسبقًا بـ `out_of_scope`)، ويحتفظ بالعقد القديم، ويمسح نتائج المراجعة حتى تُعاد. على Windows استخدم علامات تنصيص مزدوجة مع صدفة `cmd.exe` الافتراضية أو أضف `"verification_shell": "pwsh"` في العقد؛ وتُرفض الأوامر ذات العلامات المفردة مع الصدفة الافتراضية عند `task add`. كما يُسمح بـ `recontract` و`rework` من حالة `delegated` عند عدم وجود تشغيل حي (وإلا يُرفض بـ `RUN_IN_FLIGHT`).
- أمر يرفض بـ `RUN_IN_FLIGHT` بعد انقطاع مفاجئ لمنفّذ CLI ترك سجلًا عالقًا في `.maestro/session/active-runs.json`: شغّل `maestro run cleanup` لتنظيف السجلات ذات العملية الميتة أو المنتهية الصلاحية (تبقى التشغيلات الحية كما هي).
- أمر من أوامر maestro يرفض بـ `CONCURRENT_UPDATE`: أمر maestro آخر غيّر حالة المشروع أثناء تشغيله. لم يضِع شيء، شغّله مرة أخرى.
- الأمر `maestro link` يقول إن الحزمة العامة لا تشير إلى المجلد: تحقّق من `npm prefix -g`، ثم شغّل `maestro unlink` (أو `npm uninstall -g maestro-skill`) واربط من جديد من المجلد الذي تريده.

</details>

<details>
<summary>الإعداد المتقدم واختيار بيئة العمل</summary>

ابدأ بمعالج الإعداد لمرة واحدة: أول تشغيل للأمر `maestro` وحده (بأعلام أو بدونها) يفتح المعالج، والأمر `maestro -h` لا يثبّت الخطافات إلا بعد إتمامه. في طرفية تفاعلية يسألك `maestro` مرة واحدة عن الأداة الافتراضية. وبدون طرفية (داخل جلسة وكيل) يتوقف برمز الخروج ١ ويطبع الأمرين غير التفاعليين:

<div dir="ltr">

```bash
maestro config wizard --json
maestro config wizard --answer default-cli=<key>
```

</div>

المفتاح `<key>` أحد المحركات المعروضة، أو `none`. يعرض المعالج أدوات البرمجة المدعومة المثبتة فعلًا على جهازك فقط، ولا يسأل مرة ثانية أبدًا، والأمر `maestro config --reset-wizard` يعيد ضبطه.

ليس لـ OpenCode نموذج افتراضي، لذلك إذا اخترت `opencode` يسألك المعالج أيضًا عن النموذج (`provider/model` أو `provider/model#variant`). بدون طرفية أضفه إلى الإجابة، ويمكنك تغييره لاحقًا دون إعادة ضبط المعالج:

<div dir="ltr">

```bash
maestro config wizard --answer default-cli=opencode --model <provider/model>
maestro config model opencode <provider/model> [--variant <v>]
```

</div>

ولتشغيل واحد فقط: `maestro delegate --contract <file> --tier heavy --model <m> [--variant <v>]`. ومع تفعيل تفويض CLI (إعداد `-d` الخاص بك) ينفّذ ذلك التشغيل عبر منفّذ CLI، وبدونه يطبع الأمر بريفًا أصليًا. والوكيل لا يضيف `-d` بنفسه أبدًا.

بعد ذلك، في المشروع الذي تريد العمل عليه:

<div dir="ltr">

```bash
maestro init
maestro -h
maestro doctor
```

</div>

- الأمر `maestro init` ينشئ المجلد `.maestro/` في جذر المشروع.
- يعرض `maestro -ls` المضيفين واختصاراتهم، والمنفّذين المدعومين، وما اكتشفه على الجهاز والمنفّذ الافتراضي.
- بعد `maestro init` شغّل من طرفيتك `maestro -h -d -c` لتثبيت خطافات Codex وتفعيل التفويض للمشروع. اختر مع `-h` اختصارًا واحدًا من `-c` لـ Codex أو `-k` لـ Kimi أو `-a` لـ Antigravity أو `-z` لـ ZCode أو `-o` لـ OpenCode أو `-cl` لـ Claude Code.
- يضبط `maestro --cli kimi` المنفّذ الافتراضي لجميع مشاريع المستخدم دون تشغيل مهمة أو منح التفويض. يمكن الجمع بين الخيارات في `maestro -h -d -c --cli kimi`. يبقى خيار `--cli` بعد `delegate` خاصًا بمهمة واحدة.
- الأمر `maestro -h` يثبّت خطافات المشروع للبيئة الحالية (من المتغير `MAESTRO_HOST`، والافتراضي `claude-code`). ولبيئة أخرى استخدم `maestro hooks install --host <claude-code|codex|kimi-code|zcode|opencode|antigravity>`.
- الأمر `maestro doctor` يعرض حالة الخطافات لكل بيئة ويفحص الملفات المضمّنة.

</details>

<details>
<summary>صلاحيات التفويض وتعليق الحارس والتبديل بين المهمات</summary>

العلم `-d` قرارك أنت، وهو **للطرفية فقط** (أُلغي منح `/maestro -d` من داخل المحادثة):

- من طرفيتك، الأمر `maestro -d` يفعّل تفويض CLI للمشروع كله: يكتب الملف `.maestro/project/delegation.json` مدعومًا بحدث `DELEGATION_ENABLED` مسلسل بالبصمات، ويبقى مفعّلًا في كل جلسات المشروع حتى تشغّل `maestro delegation native` في الطرفية نفسها.

الوكيل لا يفعّل `-d` ولا يعطّله أبدًا: ما دام تفويض CLI مطفأً فإن أمره `maestro -d` مرفوض بالرمز `OWNER_TERMINAL_REQUIRED` (أو `OWNER_ESCAPE` على البيئات التي لا يتحقق الحارس من علاماتها)، وأمر `maestro` المجرد من الوكيل لا يلغي إعدادك. وللتحقق في أي وقت:

<div dir="ltr">

```bash
maestro status    # الوضع، حالة الحارس، ومن فعّله ومتى
maestro session   # يطبع السجل، مثلًا {"delegation": "cli", "set_by": "owner-terminal", "set_at": "..."}
```

</div>

وبدون `-d` لا تعمل أي أداة خارجية: مع الخطافات يرفض الحارس تشغيل أي محرك أو relay بالرمز `CLI_DELEGATION_DISABLED`.

### تعليق الحارس مؤقتًا

لتعديل صغير مستقل خارج دورة المهمة الكاملة (مثل تعديل تسمية أو خطأ إملائي)، يمكنك تعليق الحارس مؤقتًا من طرفيتك وإعادته بعد الانتهاء:

<div dir="ltr">

```bash
maestro guard pause --note "<السبب>"
maestro guard status
maestro guard resume --note "<السبب>"
```

</div>

أثناء التعليق تُرفع قيود كتابة الكود والتفويض بينما تبقى حماية الملفات المملوكة لـ CLI (`CLI_ONLY_FILE`) و`.maestro/setup/` (`SETUP_PROTECTED`) والروابط الصلبة (`HARDLINK_TARGET`) ومنع العبث بالخطافات وGit وأوامر المالك فعّالة. وعند تشغيل `maestro guard resume` تُنسب التعديلات التي جرت أثناء التعليق إلى `owner`، وتمنع بوابات إغلاق المراحل والأرشفة الإكمال بالرمز `GUARD_PAUSED` حتى الاستئناف. الأمران `guard pause` و`guard resume` للطرفية فقط (`OWNER_TERMINAL_REQUIRED` داخل جلسة الوكيل).

### تبديل المهمّات

عندما توقف مهمّة في منتصفها لتعمل على شيء آخر في مجلد المشروع نفسه، ضع المهمّة كاملةً جانبًا بدل إعادة تسمية `.maestro/` أو حذفه:

<div dir="ltr">

```bash
maestro mission shelve <name> --by owner --note "<كلماتك أنت>"
maestro mission resume <name> --by owner --note "<كلماتك أنت>"
maestro mission list
```

</div>

ينقل `shelve` المهمّة كاملةً إلى `.maestro/shelves/<name>/` (مع بيان يحفظ الحالة والخطة وبصمة كل ملف) ويبدأ مهمّة جديدة، أما `resume` فيعيد المهمّة المُؤرشفة كما كانت بالضبط ويضع المهمّة الجارية في جانب. والمجلدات `.maestro/setup/` و`.maestro/review/` و`.maestro/test/` من مجلدات المشروع: لا تنتقل مع shelve أو resume وتبقى في مكانها. هذان الأمران للمالك وحده: داخل جلسة وكيل يرفضان بالرمز `OWNER_TERMINAL_REQUIRED`.

العلم `-h` يعني الخطافات دائمًا. المساعدة هي `maestro --help` أو `maestro help`. والعلم المجهول يُرفض برسالة واضحة. كل الأوامر في [references/cli.md](references/cli.md).

</details>

<details>
<summary>مخططات سير العمل والمراجعة</summary>

### ما يفعله الأمر

<div dir="ltr">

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

</div>

الأمر `maestro` وحده ينفّذ ثلاث خطوات بترتيب ثابت: فحص معالج الإعداد، ثم تسجيل الجلسة، ثم الخطافات. سجل الجلسة يُكتب في `.maestro/session/current.json`، ولا يُكتب إلا في مشروع مهيّأ. وبدون طرفية يوقف المعالج التشغيل، فلا يثبّت العلم `-h` شيئًا قبل إتمام المعالج. وتعرض الحالة الجذر، والحالة الحالية، وحالة الخطة، والحالات التالية المسموحة، والأداة الافتراضية.

### دورة الحياة والبوابات

<div dir="ltr">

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

</div>

يكتب الوكيل الهدف والقيود ومعايير نجاح قابلة للاختبار، ثم يحلل وكلاء فرعيون خفيفون المستودع، ثم يكتب الوكيل ملف `PLAN.md` وملفًا لكل مرحلة. القرارات التي تحتاجك تُكتب في `QUESTIONS.md`، ولكل سؤال سبب وثلاثة خيارات بمزاياها وعيوبها وخانة لإجابتك الخاصة. تجيب أنت، وتُعدَّل الخطة، ثم تعتمدها بكلماتك، وبعدها يحفظ التجميد بصمات الخطة وملفات المراحل، ولا تُضاف مرحلة بعده. ويمكن لكل حالة غير نهائية أن تنتقل إلى `suspended` ثم تعود إليها. وكل تغيير في الحالة يضيف سطرًا واحدًا مسلسلًا بالبصمات إلى السجل `.maestro/project/history.jsonl`. التفاصيل في [references/lifecycle.md](references/lifecycle.md).

### مهمة واحدة من العقد إلى القبول

<div dir="ltr">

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

</div>

كل مهمة صغيرة تذهب إلى منفّذ بعقد من تسعة حقول (مع خياري `domain` و`verification_shell`: `"default"` أو `"pwsh"`). المهمة الأصلية تعود بالأمر `maestro task returned`، وتشغيل أداة سطر الأوامر يُعلَّم عائدًا عند انتهاء وسيط التشغيل (ويمكن إعادة تشغيل مهمة فاشلة مع `--retry-note` أو `--resume`). تحفظ الأداة فرق المهمة المعزول (مقابل `baseline_tree` أو مع `--against-head`) وتشغّل أوامر التحقق بنفسها (`maestro review gate <task>` ينفّذ الخطوتين في أمر واحد ويحفظ مخرجات `stdout`/`stderr` الكاملة المحدَّدة السقف في `verify.log`)، ويكتب مراجع مستقل (غير المنفّذ) تقريره. ولا تُغلق المرحلة إلا بقبول كل المهام، وتسجيل تحقق تشغّله الأداة، وألا يكون الحارس معلّقًا، ونتيجة نظيفة من `maestro audit verify`. وفي النهاية يدقق مراجع مستقل النتيجة كاملة، ويكتب الوكيل ملف `FINAL-REPORT.md`، ثم تُؤرشف الجلسة ويُتحقق من الأرشيف.

### الخطافات أثناء الجلسة

<div dir="ltr">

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

</div>

تعمل الحماية قبل كل استدعاء لأداة كتابة أو أداة أوامر، وتسجل كل منع في `.maestro/audit/guard.log`. وبعض الملفات التي تملكها الأداة داخل `.maestro/`، مثل ملف الحالة، ممنوعة على الجميع. وتسمح أسطر التدقيق للأمر `maestro audit verify` بتسمية كل ملف تغيّر ولا يُنسب إلى منفّذ. وخطاف التوقف يكتب أيضًا نقطة حفظ دورية. وبيئة ZCode لا تملك خطاف ما قبل الضغط ولا خطاف نهاية الجلسة، وبيئة OpenCode تحصل على الحماية والتدقيق فقط. أحداث الخطافات لكل بيئة في [references/hooks.md](references/hooks.md).

</details>

<details>
<summary>قيود الكتابة وحدود الحماية في كل بيئة</summary>

## ما الذي يُفرض

- حماية كود المنتج: عند تثبيت الخطافات تُمنع كتابة الوكيل الرئيسي خارج `.maestro/` قبل أن تحدث.
- توجيه التفويض: مع تفعيل `-d` تذهب كل مهمة برمجة (ميزات، إعادة هيكلة، إصلاح أخطاء، اختبارات ثقيلة) إلى أداة خارجية عبر `maestro delegate --tier heavy`؛ والوكيل لا يضيف علم `-d` بنفسه لأن أمره مرفوض ما دام تفويض CLI مطفأً. أما الوكلاء الفرعيون فيقتصر عملهم على التخطيط، ومراجعة ما أرجعه المنفّذ، والبحث في الويب، وجمع الأدلة، وكتابة الاختبارات الخفيفة. والأمر `maestro delegate` يرفض أي عقد غير ثقيل يكتب كودًا (`CLI_REQUIRED`). ومع الخطافات يرفض الحارس أيضًا:
  - تشغيل وكيل فرعي بلا بريف من مايسترو (`SUBAGENT_WITHOUT_BRIEF`)؛
  - كتابة وكيل فرعي لكود غير اختباري مع `-d` (`CLI_DELEGATION_REQUIRED`)؛
  - أي تشغيل مباشر لمحرك (`CLI_DIRECT_LAUNCH` مع `-d`، و`CLI_DELEGATION_DISABLED` بدونه).

  وبدون `-d` تعمل كل المهام على وكلاء فرعيين أصليين. وفي البيئات ذات خطافات الرسائل الفعّالة (Claude Code وCodex وAntigravity) تُخفَّف تذكيرات الوضع وحالة تعليق الحارس لكل محادثة وتبقى صامتة عند حالة `archived`.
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

</details>

<details>
<summary>بنية المشروع والاختبارات</summary>

## بنية المشروع

المستودع:

<div dir="ltr">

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

</div>

ما ينشئه `maestro init` في مشروعك:

<div dir="ltr">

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

</div>

الأمر `maestro init` لا يكتب إلا `state.json` و `history.jsonl` ولقطة التدقيق، وتظهر المجلدات والملفات الأخرى مع تقدم دورة الحياة والمهارات المرافقة. ويضيف أيضًا كل مجلد `.maestro` خاص (`project/` و`session/` و`evidence/` و`archive/` و`audit/` و`host/` و`shelves/` و`review/` و`test/`) إلى `.git/info/exclude`؛ ويبقى `.maestro/setup/` وحده قابلًا للمشاركة، ومجلدات المشروع الثلاثة (`setup/` و`review/` و`test/`) لا تنتقل مع shelve أو resume.

## الاختبارات

<div dir="ltr">

```bash
npm test
```

</div>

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

</details>

## الشكر والمصادر

- التفويض عبر سطر الأوامر يستخدم نسخة مثبتة ومتحققًا من بصماتها من [delegate-skills](https://github.com/amElnagdy/delegate-skills) (رخصة MIT، حقوق النشر (c) 2026 Ahmed Mohammed / amElnagdy؛ انظر [delegates/LICENSE](delegates/LICENSE)).
- قواعد العمل تتبع [andrej-karpathy-skills](https://github.com/forrestchang/andrej-karpathy-skills) لـ forrestchang (رخصة MIT، بحسب README الخاص بها).

التفاصيل في [references/lineage.md](references/lineage.md).

## الترخيص

رخصة MIT، حقوق النشر (c) 2026 Ali Nasser. انظر [LICENSE](LICENSE).

</div>
