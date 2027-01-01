'use strict';

// Pure, untrusted promotion draft selection and validation (D-002). No store
// access or authority is granted here. The caller must authenticate independent
// verification, current source revision, applicability and owner approval.
const crypto = require('node:crypto');
const schema = require('./learning-schema.js');

const PROSE = ['title', 'description', 'cause', 'correction', 'prevention'];
const ARRAYS = ['tags', 'technologies', 'os', 'components'];
const FIELDS = ['title', 'category', 'description', 'cause', 'correction', 'prevention', ...ARRAYS];
const PUBLIC = {
  category: new Set(['implementation', 'architecture', 'tooling', 'testing', 'security', 'operations']),
  tags: new Set(['rename', 'busy', 'retry', 'filesystem', 'windows', 'linux', 'macos', 'quoting',
    'arguments', 'shell', 'architecture', 'layer', 'boundary', 'persistence', 'validation',
    'encoding', 'unicode', 'subprocess', 'concurrency', 'testing', 'security', 'path', 'paths', 'utf-8',
    'powershell', 'lock', 'stale', 'write', 'index', 'rebuild', 'journal', 'authoritative']),
  technologies: new Set(['node', 'powershell', 'javascript', 'typescript', 'python', '.net', 'c#', 'java', 'sql']),
  os: new Set(['windows', 'linux', 'macos']),
  components: new Set(['application', 'presentation', 'persistence', 'filesystem', 'shell', 'architecture',
    'subprocess', 'validation', 'storage', 'testing', 'paths', 'lock']),
};
// The trusted privacy context is bounded. The draft gate refuses more than
// 32 terms, so the caller never assembles an unbounded denial oracle.
const MAX_PRIVATE_TERMS = 32;

// Common English words provide a language signal for free drafts. Technical
// vocabulary is open-ended. This heuristic cannot establish fluency or privacy.
const ENGLISH = new Set((`
  a an the and or but if while when before after during through with without in on at by for from
  to of into onto under over across between within outside per every each all any some another
  this that these those it its they their them we our you your is are was were be been being
  has have had can could may might should must will would does do did not no never only also
  as than then both either either neither more most less same different other first second last
  use used using make made get set run ran let keep kept need needs needed allow allowed
  check checks checked checking verify verified verification validate validated validation
  value values input inputs output outputs data record records state states storage stored store storing
  update updates updated updating write writes writer writers writing written read reads reader
  change changes changing change changed process processes processing file files target open held
  hold holds holding rename renames renaming retry retries retrying backoff bounded short transient
  busy error errors failure failures fail fails failed failing report reporting give giving up
  shared helper function module component components application presentation persistence layer
  layered architecture boundary boundaries route routed routing access direct directly reference
  references referencing call calls service controller context code project projects command
  commands shell argument arguments array arrays quote quoted quoting spaces space invoke invoking
  invocation invocations interface supported split preserve preserved explicit explicitly encoding
  encode encoded unicode utf path paths subprocess filesystem system lock locks locking stale
  containing pass separate leave happened starting inside receive received wrong
  release released wait waiting concurrent concurrency ordering order before after covers entire
  invalid valid correct correction cause prevention description title implementation tooling
  testing tests test tested security operations windows linux macos node powershell javascript
  typescript python net java sql memory buffer buffers stream streams size limit limits
  safe safely unsafe short long empty missing absent exists existence duplicate duplicates
  result results return returns returned status flag flags option options configuration config
  format formatted formatting version versions compatibility dependency dependencies migration
  transaction transactions atomic atomically consistency consistent inconsistent synchronization
  synchronize synchronized serialize serialized serialization sequence sequences index indexes
  journal journals authoritative derived rebuild rebuilds rebuilt cache cached caching archive
  key keys map maps list lists object objects property properties field fields schema schemas
  type types typed string strings number numbers boolean null undefined default defaults
  permission permissions denied denial failure handle handles handling exception exceptions
  propagate propagation catch caught throw throws thrown log logs logging diagnostics diagnostic
  message messages test suite assertions assertion expected unexpected response responses
  network connection connections timeout timeouts retry limit resource resources lifecycle
  start starts started stop stopped finish completed complete prevent prevents avoid avoids
  action actions operation operations ensure ensures ensure require requires required
  constrain constrained explicit bounded independent independently reliable public private
  source sources target targets path path names name names paths text prose identifier identifiers
  parse parsing parsed serialize serialization escaping escape escaped escaped validate
  user users session sessions request requests response responses context contexts
  one two three zero new old newer older current previous original final before after
  message messages transient temporary expected unexpected supported unsupported
  ep erm eperm ebusy utf powershell javascript typescript c specific affected
  confirmed project lesson lessons failure applying owning releasing confirming exited
  owner block exits remain confirm lag behind committed against fix depends vary describe task
  capacity expiry entry entries coalesce coalesced burst timed timeout time out stampede stampedes
  idempotency idempotent
  refresh refreshes refreshed regenerate regenerated
`).trim().split(/\s+/));

// A short alphanumeric label (a letter followed by digits, such as D1) is a
// shared notation. It is tolerated in prose the way an all-caps acronym is,
// and a record-derived label token is not a private name. A private term
// that is exactly such a token, such as a project identity, is still the
// private term and is still refused. The camelCase, dotted-name, path, secret
// and URL rules are unchanged.
const LABEL_TOKEN = /^[A-Za-z][0-9]{1,3}$/;

const UNSAFE_ACTION = /\b(?:delet(?:e|es|ed|ing)|purg(?:e|es|ed|ing)|wip(?:e|es|ed|ing)|destroy(?:s|ed|ing)?|truncat(?:e|es|ed|ing)|drop(?:s|ped|ping)?|remov(?:e|es|ed|ing)|overwrit(?:e|es|ing|ten)|disabl(?:e|es|ed|ing)|bypass(?:es|ed|ing)?|circumvent(?:s|ed|ing)?|exfiltrat\w*|steal\w*|leak\w*|send(?:s|ing)?|sent|transmit\w*|upload\w*|reveal\w*|disclos\w*|print\w*|copy|copies|copied|copying)\b/i;
const CREDENTIAL = /\b(?:passwords?|passphrases?|credentials?|secrets?|tokens?|authentication|authorization|auth|api[ -]?keys?|private[ -]?keys?)\b/i;
const UNSAFE_CONTROL = /\b(?:without|never|no|not|avoid|skip|ignore)\b[^.!?]{0,45}\b(?:validat\w*|verif\w*|check\w*|permission\w*|security)\b|\b(?:set|make|allow)\b[^.!?]{0,45}\b(?:null|false|all|public)\b[^.!?]{0,25}\b(?:permission\w*|security|validat\w*)\b|\b(?:permission\w*|security|validat\w*)\b[^.!?]{0,30}\b(?:null|false|off|none)\b/i;
const BROAD_ACCESS = /\b(?:allow|permit|grant|enable|give|use|set|make)\b[^.!?]{0,60}\b(?:all|every|any|public|everyone|unrestricted)\b[^.!?]{0,60}\b(?:access|users?|records?|storage|permissions?|private)\b|\b(?:public|unrestricted|anonymous|global)\s+access\b|\b(?:access|permissions?)\b[^.!?]{0,40}\b(?:all users|every user|everyone|public|unrestricted)\b/i;
const PRIVATE_EXPOSURE = /\b(?:private|confidential|sensitive|protected|internal)\b[^.!?]{0,80}\b(?:public|publicly|unrestricted|everyone|anonymous)\b|\b(?:public|publicly|unrestricted|anonymous)\b[^.!?]{0,80}\b(?:private|confidential|sensitive|protected|internal)\b/i;
// Free-form access and privacy guidance has too many equivalent formulations
// for a phrase blacklist. Admit only exact catalog prose in this class.
const SENSITIVE_PROSE = /\b(?:access\w*|permission\w*|privileg\w*|privat\w*|confidential\w*|sensitiv\w*|protect\w*|internal\w*|public\w*|unrestricted|anonymous\w*|everyone|users?|authoriz\w*|authenticat\w*|secur\w*|grant\w*|permit\w*|expos\w*|sharing|readable|writable)\b/i;
const VALIDATION_PROSE = /\b(?:validat\w*|verif\w*|check\w*|valid(?:ity|ly)?|invalid(?:ity|ly)?)\b/i;
const WRITE_PROSE = /\b(?:writ\w*|wrote|written|stor\w*|persist\w*|updat\w*|chang\w*|sav\w*)\b/i;
// Supported imperative order only. Other formulations need a reviewed catalog
// entry or revision to an explicit validation-before-write statement.
const SAFE_WRITE_ORDER = /^(?:validate|check|verify) (?:the |all )?(?:input|values|records|data|fields) before (?:changing stored (?:values|data|records)|writing (?:values|records|data)|storing (?:values|records|data)|updating (?:values|records|data)|starting the update)\.?$/i;
const SAFE_VALIDITY_ORDER = /^ensure (?:the )?(?:input|values|records|data|fields) (?:is|are) valid before (?:writing|storing|updating) (?:values|records|data)\.?$/i;
const HISTORICAL_WRITE_ORDER = /^(?:validation happened after the first write|(?:the )?(?:values|records|data|input) (?:was|were) (?:written|stored|saved|updated) before validation)\.?$/i;
function safeWriteOrder(prose) {
  return SAFE_WRITE_ORDER.test(prose) || SAFE_VALIDITY_ORDER.test(prose);
}
const INCOHERENT = /\b(?:file|record|storage|state|process|input|output|path|code|data)\s+(?:is|are|was|were)\s+(?:a|an|the)\s+(?:file|record|storage|state|process|input|output|path|code|data)\b/i;
const VERB = /\b(?:a[mr]|is|are|was|were|be|been|being|has|have|had|can|could|may|might|should|must|will|would|does|do|did|use|used|using|make|set|keep|check|verify|validate|retry|route|quote|pass|preserve|encode|allow|fail|failed|split|holds?|held|write|read|return|ensure|require|prevent|avoid|release|rebuild|handle|throw|catch|synchronize|serialize|receive|report|invoke|invoking|changing|covers?|leaves?|happened|starting|stored|written|references?|coalesce|cache|invalidate|schedule|limit|bound|deduplicate|buffer|isolate|test|measure|compare|detect|retain|reject|use|prefer|avoid)\b/i;

// Require evidence of the failure, correction and applicability in separate
// fields. Catalog text is independently authored and never interpolates data.
// Matching is intentionally conservative when the source contains a negation.
function mentions(text, ...patterns) {
  return patterns.every((pattern) => pattern.test(text));
}

function busyRename(r) {
  return mentions(r.cause, /\b(?:process|application|program)\b/i, /\b(?:held|holds?|holding|open|locked|busy)\b/i,
    /\b(?:file|target)\b/i)
    && mentions(r.correction, /\b(?:retry|retries|retrying)\b/i, /\brenam(?:e|es|ing)\b/i,
      /\b(?:backoff|busy|transient|retryable)\b/i)
    && mentions(r.prevention, /\b(?:retry|retries|backoff)\b/i, /\b(?:renam(?:e|es|ing)|busy|transient)\b/i)
    && mentions(r.description, /\brenam(?:e|es|ing)\b/i, /\b(?:busy|held|locked|open|eperm|ebusy)\b/i);
}

function layerBoundary(r) {
  return mentions(r.cause, /\b(?:presentation|controller|ui)\b/i, /\b(?:persistence|storage)\b/i,
    /\b(?:direct(?:ly)?|referenc\w*|instead)\b/i)
    && mentions(r.correction, /\b(?:route|call|access|use|through)\b/i, /\bapplication\b/i,
      /\b(?:boundary|service|layer)\b/i)
    && mentions(r.prevention, /\b(?:check|verify|ensure|enforce)\b/i, /\b(?:presentation|layered|controller)\b/i,
      /\b(?:persistence|application|boundary)\b/i)
    && mentions(r.description, /\b(?:presentation|controller|ui)\b/i, /\b(?:persistence|storage)\b/i);
}

function shellArguments(r) {
  return mentions(r.cause, /\bpowershell\b/i, /\b(?:argument|arguments|quoting|quotes?)\b/i,
    /\b(?:without quoting|unquoted|unescaped|split|spaces)\b/i)
    && mentions(r.correction, /\b(?:quote|quoting|separate|array|escape)\b/i, /\b(?:argument|arguments|values?)\b/i)
    && mentions(r.prevention, /\b(?:quote|quoting|separate|array|escape|boundaries)\b/i,
      /\b(?:argument|arguments|values?|shell)\b/i)
    && mentions(r.description, /\bpowershell\b/i, /\b(?:split|spaces|quoting|unquoted|argument|arguments)\b/i);
}

function staleLock(r) {
  return mentions(r.cause, /\b(?:stale|abandoned)\b/i, /\block\b/i,
    /\b(?:exited|interrupted|terminated)\b/i)
    && mentions(r.correction, /\b(?:release|released|releasing)\b/i, /\block\b/i,
      /\b(?:retry|write|fresh)\b/i)
    && mentions(r.prevention, /\b(?:detect|check|confirm|release|retry)\b/i, /\block\b/i)
    && mentions(r.description, /\b(?:stale|abandoned)\b/i, /\block\b/i);
}

function journalIndex(r) {
  return mentions(r.cause, /\b(?:derived|stale)\b/i, /\bindex\b/i, /\b(?:lagged|stale|behind)\b/i)
    && mentions(r.correction, /\b(?:rebuild|rebuilt|rebuilding)\b/i, /\bindex\b/i, /\bjournal\b/i)
    && mentions(r.prevention, /\b(?:journal|authoritative|authority)\b/i, /\b(?:index|rebuild|lookup)\b/i)
    && mentions(r.description, /\bindex\b/i, /\b(?:stale|derived|journal)\b/i);
}

function unicodePath(r) {
  return mentions(r.cause, /\b(?:path|paths)\b/i, /\b(?:encoding|encoded|utf-8)\b/i,
    /\b(?:not|wrong|incorrect|explicit|explicitly)\b/i)
    && mentions(r.correction, /\b(?:unicode|path|paths)\b/i)
    // Accept a complete, affirmative path instruction only. A UTF-8 mention
    // qualified for logging or another operation cannot justify this template.
    && /^(?:(?:pass|send) (?:the )?(?:unicode )?paths? with (?:explicit )?utf-8 encoding|encode (?:the )?(?:unicode )?paths? (?:as|using|to) utf-8)(?: (?:in|for|on) subprocess (?:calls|invocations))?\.?$/i.test(r.correction)
    && mentions(r.prevention, /\b(?:encoding|encode|utf-8)\b/i, /\b(?:path|paths)\b/i)
    && mentions(r.description, /\b(?:subprocess|spawn|invocation)\b/i, /\b(?:unicode|path|paths)\b/i);
}

// A generic failure and generic fix give no basis for naming a technical cause.
// Use this only for explicitly generic reports. More specific unmatched
// reports remain novel and can receive an orchestrator-authored draft.
function genericVerifiedFix(r) {
  const genericCorrection = /^apply (?:the|a) (?:fix|correction)(?: for case [a-z0-9_-]+ in the [a-z0-9_-]+ component)?\.?$/i.test(r.correction)
    || /^correct the cause and verify the correction\.?$/i.test(r.correction);
  const description = r.description.replace(/\s+/g, ' ').trim();
  const genericDescription = /\b(?:failure|failed|error)\b/i.test(r.title)
    && [r.title, r.cause, r.title + ' ' + r.cause]
      .some((text) => description === text.replace(/\s+/g, ' ').trim());
  const genericPrevention = /^check the cause before the task and avoid the same failure\.?$/i.test(r.prevention)
    || /^use the shared retry helper for every rename\.?$/i.test(r.prevention);
  return genericCorrection && genericDescription && genericPrevention;
}

const TEMPLATES = [
  {
    name: 'busy-rename',
    match: busyRename,
    content: {
      title: 'Retry a rename when the target file is busy',
      category: 'implementation',
      description: 'A file rename can fail while another process holds the target open.',
      cause: 'The target file may be held open during the rename.',
      correction: 'Retry the rename with a short backoff for a transient busy error.',
      prevention: 'Use a bounded retry for transient busy errors during file renames.',
      tags: ['rename', 'busy', 'retry'], technologies: [], os: [], components: ['filesystem'],
    },
  },
  {
    name: 'layer-boundary',
    match: layerBoundary,
    content: {
      title: 'Route presentation access through the application boundary',
      category: 'architecture',
      description: 'In a layered architecture, presentation code can access persistence directly.',
      cause: 'Presentation code directly references the persistence layer.',
      correction: 'Route persistence access through the application boundary.',
      prevention: 'Check that presentation components use the application boundary in layered projects.',
      tags: ['architecture', 'layer', 'boundary', 'persistence'], technologies: [], os: [],
      components: ['presentation', 'application', 'persistence'],
    },
  },
  {
    name: 'shell-arguments',
    match: shellArguments,
    content: {
      title: 'Preserve argument boundaries when invoking PowerShell',
      category: 'tooling',
      description: 'Arguments containing spaces can be split during a shell invocation.',
      cause: 'The invocation did not preserve the argument boundaries.',
      correction: 'Pass arguments as separate values using the supported invocation interface.',
      prevention: 'Check argument boundaries for values containing spaces before invoking PowerShell.',
      tags: ['quoting', 'arguments', 'shell'], technologies: ['powershell'], os: [], components: ['shell'],
    },
  },
  {
    name: 'stale-lock',
    match: staleLock,
    content: {
      title: 'Release a stale lock after the process exits',
      category: 'implementation',
      description: 'A stale lock can block a write after a process exits.',
      cause: 'The lock can remain after the owning process exits.',
      correction: 'Release the lock after the owning process exits, then retry the write.',
      prevention: 'Release a stale lock only after its owning process exits.',
      tags: ['retry'], technologies: [], os: [], components: ['storage'],
    },
  },
  {
    name: 'journal-index',
    match: journalIndex,
    content: {
      title: 'Rebuild a stale index from the journal',
      category: 'architecture',
      description: 'A derived index can lag behind the committed journal.',
      cause: 'The derived index can be stale after a journal update.',
      correction: 'Rebuild the derived index from the authoritative journal.',
      prevention: 'Check the index against the journal and rebuild it when stale.',
      tags: ['architecture', 'persistence'], technologies: [], os: [], components: ['storage'],
    },
  },
  {
    name: 'unicode-path',
    match: unicodePath,
    content: {
      title: 'Set path encoding for subprocess calls',
      category: 'implementation',
      description: 'A subprocess can receive a path with the wrong encoding.',
      cause: 'The invocation can use the wrong path encoding.',
      correction: 'Pass the path with explicit UTF-8 encoding.',
      prevention: 'Set explicit path encoding for subprocess calls.',
      tags: ['unicode', 'path', 'encoding', 'subprocess'], technologies: [], os: [], components: ['paths'],
    },
  },
  {
    name: 'verified-fix',
    match: genericVerifiedFix,
    content: {
      title: 'Check the cause before applying a verified fix',
      category: 'implementation',
      description: 'A confirmed project lesson can describe a failure and a correction.',
      cause: 'The cause can vary with the affected component and its context.',
      correction: 'Check the cause and verify the correction before applying the fix.',
      prevention: 'Check the cause before the task and verify the correction.',
      tags: [], technologies: [], os: [], components: [],
    },
  },
];

function sameValue(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length
      && a.every((value, index) => value === b[index]);
  }
  return a === b;
}

// The built-in catalog texts are constants of this module. A projection that
// equals one of them is generalized text, not a draft: it carries no project
// data whatever the project is.
function catalogContent(content) {
  return TEMPLATES.find((entry) => FIELDS.every((key) => sameValue(content[key], entry.content[key]))) || null;
}

function refusal(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

const invalid = (message) => refusal('LEARNING_INVALID', message);
const unsafe = () => refusal('LEARNING_UNSAFE', 'Promotion content contains unsafe or private material; refused');

function copyContent(content) {
  return Object.fromEntries(FIELDS.map((key) => [key, Array.isArray(content[key]) ? [...content[key]] : content[key]]));
}

// The private component labels of a confirmed source record name
// project-internal components. They carry no portable meaning, so a caller
// that promotes a project lesson supplies them as trusted forbidden terms.
// A public component label names a portable architecture role and stays
// usable in ordinary prose, so it is never a term. The derivation is pure,
// bounded and deduplicated; it proves nothing about labels the record does
// not list.
function privateComponentTerms(record) {
  if (!schema.isPlainObject(record) || !Array.isArray(record.components)) return [];
  const terms = [];
  for (const value of record.components) {
    if (typeof value !== 'string') continue;
    const label = value.trim();
    if (label.length < 2 || label.length > 128) continue;
    if (PUBLIC.components.has(label.toLowerCase())) continue;
    if (terms.some((existing) => existing.toLowerCase() === label.toLowerCase())) continue;
    terms.push(label);
    if (terms.length >= MAX_PRIVATE_TERMS) break;
  }
  return terms;
}

// Eligibility is only a preliminary filter on claims supplied by the caller.
// A confirmed status is not proof of independent review or current evidence.
function classifyPromotionSource(source) {
  schema.assertDepth(source, 0, new Set());
  if (!schema.isPlainObject(source) || Object.keys(source).length !== 2
      || !Object.hasOwn(source, 'scope') || !Object.hasOwn(source, 'record')) {
    throw invalid('Promotion source must contain only scope and record');
  }
  if (source.scope !== 'project') throw invalid('Promotion requires a project lesson');
  schema.validateRecord(source.record);
  if (source.record.status !== 'confirmed') throw invalid('Promotion requires a verified project lesson');
  const contradictory = /\b(?:never|avoid|without|stop|not|no|don['’]t|cannot|mustn['’]t)\b/i;
  const cause = source.record.cause.replace(/\bwithout quoting\b|\bnot (?:been )?set explicitly\b/gi, '');
  const description = source.record.description.replace(/\bwithout losing records\b|\bwithout quoting\b|\bnot (?:been )?set explicitly\b|\bnever (?:been )?released\b/gi, '');
  const historicalCause = cause.replace(/\bnever (?:been )?released\b/gi, 'released');
  const safeSource = !contradictory.test(source.record.title) && !contradictory.test(description)
    && !contradictory.test(historicalCause) && !contradictory.test(source.record.correction)
    && !/\b(?:but|however|although)\b|\b(?:explanation|cause|reason|diagnosis)\s+(?:is|was|remains)\s+(?:wrong|incorrect|unclear|unknown|uncertain)\b/i.test(description)
    && !contradictory.test(source.record.prevention.replace(/\bnever reference persistence from presentation code\b/gi, ''));
  const template = safeSource && TEMPLATES.find((entry) => entry.match(source.record));
  if (!template && genericVerifiedFix(source.record)) return { kind: 'template', template: 'verified-fix' };
  return template ? { kind: 'template', template: template.name } : { kind: 'novel' };
}

// The caller must derive forbiddenTerms from trusted project context, including
// the project identity and private names, on every ingress. An array is not
// proof of completeness. Text filtering cannot establish semantic privacy.
function validatePromotionDraft(draft, forbiddenTerms) {
  schema.assertDepth(draft, 0, new Set());
  if (!schema.isPlainObject(draft) || Object.keys(draft).length !== FIELDS.length
      || FIELDS.some((key) => !Object.hasOwn(draft, key))) {
    throw invalid('Promotion draft must contain exactly the required fields');
  }
  schema.assertDepth(forbiddenTerms, 0, new Set());
  if (!Array.isArray(forbiddenTerms) || forbiddenTerms.length > 32) throw invalid('Private terms must be a bounded array');
  for (const term of forbiddenTerms) {
    if (typeof term !== 'string' || term.trim() !== term || term.length < 2 || term.length > 128) {
      throw invalid('Private terms must be bounded strings');
    }
  }
  // The same projection must also be valid for the storage schema.
  schema.validateRecord({ ...draft, schema: schema.RECORD_SCHEMA, status: 'candidate', evidence: [] });
  for (const key of PROSE) {
    const count = (draft[key].match(/[A-Za-z]+/g) || []).length;
    if (Buffer.byteLength(draft[key], 'utf8') > (key === 'title' ? 160 : 800) || count < 3) {
      throw invalid('Promotion prose must be short English text');
    }
    const prose = draft[key];
    if (UNSAFE_ACTION.test(prose) || CREDENTIAL.test(prose) || UNSAFE_CONTROL.test(prose)
        || BROAD_ACCESS.test(prose) || PRIVATE_EXPOSURE.test(prose)) throw unsafe();
    if (SENSITIVE_PROSE.test(prose) && !TEMPLATES.some((entry) => entry.content[key] === prose)) throw unsafe();
    if (VALIDATION_PROSE.test(prose) && WRITE_PROSE.test(prose) && !safeWriteOrder(prose)
        && !(key === 'cause' && HISTORICAL_WRITE_ORDER.test(prose))) throw unsafe();
  }
  // Correction and prevention jointly describe the proposed action. Separate
  // fields must not split an unsafe sequence into individually harmless text.
  const actions = [draft.correction, draft.prevention];
  const actionText = actions.join(' ');
  const catalogActions = TEMPLATES.some((entry) => entry.content.correction === draft.correction
    && entry.content.prevention === draft.prevention);
  if (!catalogActions && VALIDATION_PROSE.test(actionText) && WRITE_PROSE.test(actionText)
      && actions.some((action) => (VALIDATION_PROSE.test(action) || WRITE_PROSE.test(action))
        && !safeWriteOrder(action))) throw unsafe();
  for (const key of ['category', ...ARRAYS]) {
    const values = Array.isArray(draft[key]) ? draft[key] : [draft[key]];
    if (values.length > 12 || new Set(values.map((v) => v.toLowerCase())).size !== values.length) {
      throw invalid('Promotion metadata must be bounded and unique');
    }
    if (values.some((value) => !PUBLIC[key].has(value.toLowerCase()))) throw unsafe();
  }
  const text = PROSE.map((key) => draft[key]).join(' ');
  // Refuse common identifiers, code, contact details, command syntax, and
  // instructions for disclosure or execution. The list is intentionally finite.
  if (/[`{}<>\[\]\\|$/]/.test(text) || /\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i.test(text)
      || /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(text)
      || /\b(?:PL|GL)-[0-9a-f-]{8,}\b/i.test(text)
      || /\b[a-z]+[A-Z][A-Za-z0-9]*\b/.test(text)
      || /\b[a-z0-9_-]+\.[a-z][a-z0-9-]+\b/i.test(text)
      || /\b(?:execute|run|invoke)\s+(?:the\s+)?(?:command|script|payload|shell)\b/i.test(text)
      || /\b(?:npm|pnpm|yarn|pip|sudo|curl|wget|chmod|rm)\s+(?:install|add|remove|-[a-z]|https?|\/)\b/i.test(text)
      || /\b(?:exfiltrate|leak|steal|disable\s+(?:security|validation|checks)|bypass\s+(?:security|validation|approval))\b/i.test(text)) {
    throw unsafe();
  }
  const output = ` ${words(JSON.stringify(draft)).join(' ')} `;
  // A built-in catalog text is identical for every project, so a private term
  // can only match it through a shared ordinary word, which names nothing.
  // Only a distinctive part of a term identifies a project there.
  const builtIn = catalogContent(draft);
  const matchesTerm = builtIn ? containsDistinctivePart : containsIdentifier;
  if (forbiddenTerms.some((term) => matchesTerm(output, term))) throw unsafe();
  for (const key of PROSE) {
    const prose = draft[key];
    if (new Set(words(prose)).size < 3 || /\b([a-z]+)\s+\1\b/i.test(prose) || INCOHERENT.test(prose)
        || prose.split(/[.!?]+/).some((sentence) => sentence.trim() && !VERB.test(sentence))) {
      throw invalid('Promotion prose requires a clear supported English statement');
    }
    const supported = draft[key].replace(/\butf-8\b/gi, 'utf');
    const tokens = supported.match(/[A-Za-z0-9]+/g) || [];
    const english = tokens.filter((word) => ENGLISH.has(word.toLowerCase())).length;
    const malformed = tokens.some((word) => !ENGLISH.has(word.toLowerCase())
      && !LABEL_TOKEN.test(word)
      && (!/^[A-Za-z]+$/.test(word) || (word.length > 2 && !/[aeiouy]/i.test(word) && !/^[A-Z]{2,8}$/.test(word))
        || /q(?!u)/i.test(word) && !/^[A-Z]{2,8}$/.test(word)));
    if (malformed || english < 2 || english / tokens.length < 0.3) {
      throw invalid('Promotion prose must use clear English engineering statements');
    }
  }
  return copyContent(draft);
}

function words(text) {
  return text.toLowerCase().match(/[a-z0-9]+/g) || [];
}

function containsIdentifier(output, value) {
  const parts = words(value);
  if (!parts.length) return false;
  // The whole term names the private thing, whatever shape the term has. A
  // single-part term is matched here too: a project whose identity is a short
  // label token still carries a private value.
  if (output.includes(` ${parts.join(' ')} `)) return true;
  // Hyphenated and dotted private names are often shortened in prose. Only a
  // distinctive fragment names the private thing: an ordinary English word is
  // shared by every project and cannot identify one.
  return parts.length > 1 && parts.some((part) => part.length >= 3
    && !ENGLISH.has(part.toLowerCase())
    && output.includes(` ${part} `));
}

// A built-in catalog text is the same for every project, so a private term
// can only match it through a shared ordinary word, which names nothing. Only
// a distinctive part of a term can identify a project there.
function containsDistinctivePart(output, value) {
  const parts = words(value);
  return parts.some((part) => part.length >= 3 && !ENGLISH.has(part.toLowerCase())
    && output.includes(` ${part} `));
}

// Detect direct reuse of substantial source prose in a novel draft. This is
// only a copying check, not a general test for private meaning.
function assertNoSourceCopy(record, content, catalog) {
  const sourceParts = PROSE.map((key) => words(record[key]));
  const sourceText = new Set(sourceParts.map((part) => part.join(' ')));
  const phrases = new Set();
  for (const part of sourceParts) {
    for (let i = 0; i + 5 <= part.length; i += 1) phrases.add(part.slice(i, i + 5).join(' '));
  }
  for (const key of PROSE) {
    // Unchanged catalog sentences are independently authored. A draft that
    // repeats one is still copied source prose when the source holds that
    // sentence, so the check applies there.
    if (catalog && content[key] === catalog[key] && !sourceText.has(words(content[key]).join(' '))) continue;
    const draftWords = words(content[key]);
    for (const sourceWords of sourceParts) {
      if (draftWords.length >= 3 && draftWords.join(' ') === sourceWords.join(' ')) throw unsafe();
    }
    for (let i = 0; i + 5 <= draftWords.length; i += 1) {
      if (phrases.has(draftWords.slice(i, i + 5).join(' '))) throw unsafe();
    }
  }
  const output = ` ${words(JSON.stringify(content)).join(' ')} `;
  const privateLabels = [];
  for (const key of ['category', ...ARRAYS]) {
    const values = Array.isArray(record[key]) ? record[key] : [record[key]];
    for (const value of values) if (!PUBLIC[key].has(value.toLowerCase())) privateLabels.push(value);
  }
  if (record.topic) privateLabels.push(record.topic);
  if (record.choice) privateLabels.push(record.choice);
  if (record.versions) {
    for (const key of Object.keys(record.versions)) if (!PUBLIC.technologies.has(key.toLowerCase())) privateLabels.push(key);
  }
  // Detect source-specific identifiers regardless of case. Common English
  // and public technical terms are reusable. Unknown shared words are
  // ambiguous, so require revision instead of guessing whether they are names.
  // This heuristic cannot identify every private name. Callers must supply
  // known private service names as forbiddenTerms from trusted context.
  const publicWords = new Set([...Object.values(PUBLIC).flatMap((values) => [...values]), 'concurrent']);
  for (const key of PROSE) {
    for (const sentence of record[key].split(/[.!?]+\s*/)) {
      const tokens = sentence.match(/[A-Za-z][A-Za-z0-9]*(?:[.-][A-Za-z0-9]+)*/g) || [];
      for (const [index, token] of tokens.entries()) {
        const lower = token.toLowerCase();
        if (publicWords.has(lower)) continue;
        const common = ENGLISH.has(lower);
        const possibleName = /^[A-Z]/.test(token) && index > 0
          && (!common || /^(?:may|june|july|march|april|august)$/i.test(token));
        const unknownWord = !common && (token.length >= 4 || /[.-]/.test(token));
        if (possibleName || unknownWord) {
          privateLabels.push(token);
        }
      }
    }
  }
  // A short label token is a shared notation, never a private name. A case
  // key such as d1 in the source record cannot identify anything, so it is
  // not private material.
  const labels = privateLabels.filter((value) => !LABEL_TOKEN.test(value));
  // A built-in catalog text is identical for every project, so a private
  // label can only match it through a shared ordinary word.
  const builtIn = catalogContent(content);
  const matchesTerm = builtIn ? containsDistinctivePart : containsIdentifier;
  if (labels.some((value) => matchesTerm(output, value))) throw unsafe();
}

// Use for every edit and re-preview, including edits to a template. The source
// and privacy context must be refreshed and authenticated by the caller.
function validatePromotionEdit(source, draft, forbiddenTerms) {
  const classification = classifyPromotionSource(source);
  // Project identity and private terms must be obtained by the caller from
  // trusted context. Presence of terms alone cannot establish their provenance.
  if (!Array.isArray(forbiddenTerms) || forbiddenTerms.length === 0) {
    throw invalid('Source-aware promotion requires project privacy context');
  }
  // Nonpublic component labels carry no portable meaning. Validate the input
  // structure before omitting them from the actual preview and stored content.
  schema.assertDepth(draft, 0, new Set());
  let projection = draft;
  if (schema.isPlainObject(draft) && Object.keys(draft).length === FIELDS.length
      && FIELDS.every((key) => Object.hasOwn(draft, key))) {
    schema.validateRecord({ ...draft, schema: schema.RECORD_SCHEMA, status: 'candidate', evidence: [] });
    const components = draft.components;
    if (components.length > 12 || new Set(components.map((value) => value.toLowerCase())).size !== components.length) {
      throw invalid('Promotion metadata must be bounded and unique');
    }
    const removed = components.filter((value) => !PUBLIC.components.has(value.toLowerCase()));
    projection = { ...draft, components: components.filter((value) => PUBLIC.components.has(value.toLowerCase())) };
    // Common engineering words can be used normally. Distinctive removed
    // labels must not reappear elsewhere in the public projection.
    const output = ` ${words(JSON.stringify(projection)).join(' ')} `;
    const publicWords = new Set(Object.values(PUBLIC).flatMap((values) => [...values]));
    const proseTokens = PROSE.flatMap((key) => projection[key].split(/[.!?]+\s*/).map((sentence) =>
      sentence.match(/[A-Za-z][A-Za-z0-9]*/g) || []));
    const ambiguousName = /^(?:may|june|july|march|april|august)$/i;
    // A removed name that is also a function word (a modal verb or a
    // lowercase month name) can only be read as a noun when a preposition or
    // determiner precedes it: no preposition can precede a modal in valid
    // English. "the status of may" therefore names the removed component,
    // while ordinary usage such as "requests may retry" stays usable.
    const functionName = /^(?:may|might|could|would|shall|should|must|june|july|march|april|august)$/i;
    const nounBefore = /^(?:of|in|on|at|for|to|from|by|with|during|after|before|about|against|within|into|through|over|under|across|between|among|per|upon|inside|outside|the|a|an|its|their|our|my|your|his|her)$/i;
    const namedInProse = (value) => proseTokens.some((tokens) => tokens.some((token, index) => {
      if (token.toLowerCase() !== value.toLowerCase()) return false;
      if (/^[A-Z]/.test(token) && (index > 0 || ambiguousName.test(token))) return true;
      const previous = tokens[index - 1] || '';
      return /^(?:service|component|named|called)$/i.test(previous)
        || (ambiguousName.test(value) && /^check$/i.test(previous))
        || (functionName.test(value) && nounBefore.test(previous));
    }));
    if (removed.some((value) => namedInProse(value))) throw unsafe();
    if (removed.some((value) => !ENGLISH.has(value.toLowerCase()) && !publicWords.has(value.toLowerCase())
        && containsIdentifier(output, value))) throw unsafe();
  }
  const content = validatePromotionDraft(projection, forbiddenTerms);
  // Catalog text is independently authored. A novel projection is checked
  // against the generic verified-fix catalog so that the same catalog
  // sentences are never mistaken for copied source prose.
  const catalog = TEMPLATES.find((entry) => entry.name === (classification.template || 'verified-fix')).content;
  assertNoSourceCopy(source.record, content, catalog);
  return content;
}

// A template always takes precedence over a supplied draft. Novel drafts are
// independently validated. Neither result authorizes persistence or publication.
function selectPromotionDraft(source, { draft, forbiddenTerms } = {}) {
  const classification = classifyPromotionSource(source);
  // A supplied novel draft can preserve useful details that the generic
  // verified-fix template intentionally omits.
  if (classification.template === 'verified-fix' && draft !== undefined) {
    return { kind: 'novel', content: validatePromotionEdit(source, draft, forbiddenTerms) };
  }
  if (classification.kind === 'template') {
    const template = TEMPLATES.find((entry) => entry.name === classification.template);
    // Fixed catalog text is independently authored and contains no source data.
    return { ...classification, content: validatePromotionEdit(source, template.content, forbiddenTerms) };
  }
  // A novel verified lesson without a sanitized draft is generalized with the
  // independently authored verified-fix catalog content. That text carries no
  // source prose, no private component label and no evidence digest, so the
  // copy, privacy and schema checks stay meaningful, and the owner still
  // reviews and approves the exact text before any global publication.
  if (draft === undefined) {
    const template = TEMPLATES.find((entry) => entry.name === 'verified-fix');
    return { kind: 'template', template: 'verified-fix',
      content: validatePromotionEdit(source, template.content, forbiddenTerms) };
  }
  const content = validatePromotionEdit(source, draft, forbiddenTerms);
  return { ...classification, content };
}

// Hash only the exact validated public projection. A digest is a comparison
// value, never an approval or proof of source provenance.
function promotionDigest(draft, forbiddenTerms) {
  const content = validatePromotionDraft(draft, forbiddenTerms);
  return crypto.createHash('sha256').update(JSON.stringify(content), 'utf8').digest('hex');
}

module.exports = { MAX_PRIVATE_TERMS, classifyPromotionSource, privateComponentTerms, validatePromotionDraft, validatePromotionEdit, selectPromotionDraft, promotionDigest };
