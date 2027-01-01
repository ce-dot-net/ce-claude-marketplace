// 8.4.40: secret values that 8.4.39 left readable in all four cleaning functions (redact, redactSafe, cleanText, cleanName), and two label
// findings that hid a plain word. Values are invented.
import { expect } from 'claude-code/testing'
import { test } from './t.ts'
import { redact, redactSafe } from '../lib/redact.ts'
import { cleanName, cleanText } from '../lib/clean.ts'

const V = 'Wq2Zm8Xt5Vb1'
const ALL: [string, (s: string) => string][] = [['redact', redact], ['redactSafe', redactSafe], ['cleanText', s => cleanText(s)?.text ?? String(cleanText(s))], ['cleanName', cleanName]]
const out = (f: (s: string) => string, s: string) => { const o = f(s) as any; return typeof o === 'string' ? o : JSON.stringify(o) }
// every function hides V (no 5-character piece of it readable); every function but cleanName keeps the listed text
function hidden(cases: [string, string[]][]): string[] {
  const bad: string[] = []
  for (const [t, keep] of cases) for (const [n, f] of ALL) {
    const o = out(f, t)
    if (o.includes(V) || o.includes(V.slice(0, 5)) || o.includes(V.slice(-5))) bad.push(`${n} shows the value: ${JSON.stringify(t)} => ${JSON.stringify(o)}`)
    if (n !== 'cleanName') for (const k of keep) if (!o.includes(k)) bad.push(`${n} lost ${JSON.stringify(k)}: ${JSON.stringify(t)} => ${JSON.stringify(o)}`)
  }
  return bad
}
function unchanged(lines: string[]): string[] {
  const bad: string[] = []
  for (const t of lines) for (const [n, f] of ALL) { const o = out(f, t); if (o !== t) bad.push(`${n}: ${JSON.stringify(t)} => ${JSON.stringify(o)}`) }
  return bad
}


// rule 2: a value attribute whose sibling key / name attribute is a secret name (either order)
test('rule 2: <add key="<secret name>" value="<v>" /> hides the value', () => {
  expect(hidden([
    [`<add key="ConnectionPassword" value="${V}" />`, ['<add key="ConnectionPassword" value="', '" />']],
    [`<add name="ApiKey" value="${V}"/>`, ['<add name="ApiKey" value="']],
    [`<add value='${V}' key='ClientSecret' />`, ["<add value='", "' key='ClientSecret' />"]],
    [`  <add key = "DbToken"  value = "${V}" />`, ['<add key = "DbToken"']],
  ])).toEqual([])
})
test('rule 2: a plain key keeps its value, an empty value stays empty', () => {
  expect(unchanged(['<add key="Timeout" value="30" />', '<add key="BaseUrl" value="https://h.test/a" />'])).toEqual([])
  expect(redact('<add key="ConnectionPassword" value="" />')).toBe('<add key="ConnectionPassword" value="" />')
})

// rule 3: PowerShell writes of a secret-named environment variable
test('rule 3: Set-Item / New-Item Env:<secret name> and SetEnvironmentVariable hide the value', () => {
  expect(hidden([
    [`Set-Item Env:API_KEY "${V}"`, ['Set-Item Env:API_KEY ']],
    [`Set-Item -Path Env:GITHUB_TOKEN -Value ${V}`, ['Set-Item -Path Env:GITHUB_TOKEN -Value ']],
    [`New-Item -Path Env:\\DB_PASSWORD -Value "${V}"`, ['New-Item -Path Env:\\DB_PASSWORD -Value ']],
    [`[Environment]::SetEnvironmentVariable("API_KEY", "${V}")`, ['[Environment]::SetEnvironmentVariable("API_KEY", ']],
    [`[System.Environment]::SetEnvironmentVariable('CLIENT_SECRET', '${V}', 'User')`, ["SetEnvironmentVariable('CLIENT_SECRET', "]],
    [`$env:API_KEY = "${V}"`, ['$env:API_KEY = ']],
  ])).toEqual([])
})
test('rule 3: a plain variable and a read stay as they are', () => {
  expect(unchanged(['Set-Item Env:LOG_LEVEL "debug"', 'Get-Item Env:API_KEY', '[Environment]::SetEnvironmentVariable("LOG_LEVEL", "debug")'])).toEqual([])
  expect(redact('echo $env:API_KEY')).toBe('echo $env:API_KEY')
})
test('rule 2: other attributes between, the other quote inside, a long value and a tag over two lines do not spare the value', () => {
  const long = 'a'.repeat(600)
  expect(hidden([
    [`<add key="DbPassword" description="x" value="${V}" />`, ['<add key="DbPassword" description="x" value="']],
    [`<add value="${V}" description="x" key="DbPassword" />`, ['" description="x" key="DbPassword" />']],
    [`<add key="DbPassword" value="it's${V}" />`, ['<add key="DbPassword" value="']],
    [`<add key='DbPassword' value='say "${V}"' />`, ["<add key='DbPassword' value='"]],
    [`<add value="it's${V}" key="DbPassword" />`, ['key="DbPassword" />']],
    [`<add value="${long}${V}" key="DbPassword" />`, ['key="DbPassword" />']],
    [`<add key="DbPassword"\n     value="${V}" />`, ['<add key="DbPassword"\n     value="']],
  ])).toEqual([])
  expect(unchanged(['<add key="Timeout" description="x" value="30" />', '<add value="30" description="it\'s" key="Timeout" />'])).toEqual([])
})

// rule 4: a plain word before '=key' is a name, not a value glued to a label ('?sort=key' hid 'sort')
test('rule 4: a query name before =key stays readable', () => {
  expect(unchanged(['GET /api/users?sort=key&order=asc', 'GET /v1/items?by=keys#top'])).toEqual([])
  // only the plain name right before '=key' is newly readable: cleanName still hides the 'a?' before it, as 8.4.39 did
  for (const f of [redact, redactSafe, (s: string) => cleanText(s)?.text ?? String(cleanText(s))]) expect(f('/a?orderBy=key')).toBe('/a?orderBy=key')
  expect([cleanName('/a?orderBy=key').includes('orderBy=key'), cleanName('/a?orderBy=key').includes('a?')]).toEqual([true, false])
})
test('rule 4: what follows =key/ and a name with digits stay hidden', () => {
  expect(hidden([[`x=key/${V}`, ['=key/']], [`GET /a?sort=key&key=${V}`, ['/a?sort=key&key=']]])).toEqual([])
  expect(redact(`/a?${V}=key`)).not.toContain(V)
})

// rule 5: 'KEY_DIR=keys/' hid 'DIR' (the same cause as rule 4: a name of letter runs and separators before '=keys')
test('rule 5: an env name before =keys/ stays readable', () => {
  expect(unchanged(['KEY_DIR=keys/', 'GPG-HOME=keys'])).toEqual([])
  // cleanName reads 'export KEY_DIR' as one name: only the plain name right before '=keys' is newly readable, 'export' stays hidden as in 8.4.39
  for (const f of [redact, redactSafe, (s: string) => cleanText(s)?.text ?? String(cleanText(s))]) expect(f('export KEY_DIR=keys/')).toBe('export KEY_DIR=keys/')
  expect(cleanName('export KEY_DIR=keys/')).toBe('[redacted] KEY_DIR=keys/')
  expect(hidden([[`KEY_DIR=keys/${V}`, ['KEY_DIR=keys/']]])).toEqual([])
  expect(redact(`KEY_${V}=keys/`)).not.toContain(V)
})


// rule 7: an assignment into the environment with a secret-named key
test('rule 7: os.environ["API_KEY"] = "v" (and process.env, ENV, $_ENV) hides the value', () => {
  expect(hidden([
    [`os.environ["API_KEY"] = "${V}"`, ['os.environ["API_KEY"] = ']],
    [`os.environ['GITHUB_TOKEN']='${V}'`, ["os.environ['GITHUB_TOKEN']="]],
    [`process.env["DB_PASSWORD"] = '${V}';`, ['process.env["DB_PASSWORD"] = ']],
    [`ENV['CLIENT_SECRET'] = "${V}"`, ["ENV['CLIENT_SECRET'] = "]],
    [`$_ENV['API_KEY'] = '${V}';`, ["$_ENV['API_KEY'] = "]],
  ])).toEqual([])
})
test('rule 7: a read, a comparison and a plain key stay as they are', () => {
  expect(unchanged(['os.environ["LOG_LEVEL"] = "debug"'])).toEqual([])
  for (const t of ['x = os.environ["API_KEY"]', 'os.environ.get("API_KEY")']) { expect(redact(t)).toBe(t); expect(redactSafe(t)).toBe(t) }  // (cleanName already hid 'x = os.environ' as a folder)
  expect(redact(`if os.environ["API_KEY"] == "x":`)).toBe(`if os.environ["API_KEY"] == "x":`)
})

// rule 8: any subscript assignment whose quoted key is a secret label
test('rule 8: headers["X-Api-Key"] = "v" and other secret-keyed subscripts hide the value', () => {
  expect(hidden([
    [`headers["X-Api-Key"] = "${V}"`, ['headers["X-Api-Key"] = ']],
    [`cfg['password']=${V}`, ["cfg['password']="]],
    [`req.headers["Authorization"] = \`Bearer ${V}\``, ['req.headers["Authorization"] = ']],
    [`$arr['client_secret'] = '${V}';`, ["$arr['client_secret'] = "]],
  ])).toEqual([])
  // guard: a Terraform variable default was hidden already
  expect(hidden([[`variable "db_password" { default = "${V}" }`, ['variable "db_password"']]])).toEqual([])
})
test('rule 8: a read, a comparison and a plain key stay as they are', () => {
  expect(unchanged(['headers["X-Request-Id"] = "abc-123"'])).toEqual([])
  for (const t of ['print(headers["X-Api-Key"])', 'if h["token"] === "x"', 'd["token"] => 1']) { expect(redact(t)).toBe(t); expect(redactSafe(t)).toBe(t) }
})

// rules 1 (the value after -p of a registry login) and 6 (an XML element named for a secret) left 8.4.40 (named limits in the CHANGELOG): only the
// guard cases stay, forms other rules already hide and ordinary text that no release changes
test('guards of the rules that left 8.4.40: other rules still hide these, ordinary text stays', () => {
  expect(hidden([[`<password type="plain">${V}</password>`, []], [`<password >${V}</password >`, []], [`<password note="a>b">${V}</password>`, []]])).toEqual([])
  expect(unchanged(['<timeout>30</timeout>', '<password></password>', '<name>app</name>', '<string name="app_name">Shop</string>', '<password/>',
    'docker run -p 8080:80 nginx', 'docker compose -p shop up -d', 'docker login registry.example.test', 'podman run -p 5432:5432 db', 'npm login -p',
    'docker --context prod run -p 8080:80 nginx', 'docker login r.test \\\n  && docker run -p 80:80 x'])).toEqual([])
  for (const t of ['use <password> here', 'echo "DB_CONN=<password>"', 'see (<password>) below', 'the <password>']) expect(redact(t)).toBe(t)
})
