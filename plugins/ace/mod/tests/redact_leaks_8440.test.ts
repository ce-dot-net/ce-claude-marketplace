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

// rule 1: the value after -p of a registry login command
test('rule 1: the value after -p of docker / podman / helm registry login is hidden', () => {
  expect(hidden([
    [`docker login -u ci -p ${V} registry.example.test`, ['docker login -u ci -p ']],
    [`docker login -p ${V}`, ['docker login -p ']],
    [`docker login -u ci -p=${V} r.test`, ['docker login -u ci -p=']],
    [`docker login -u ci -p${V}`, ['docker login -u ci -p']],
    [`podman login -u x -p ${V} quay.example.test`, ['podman login -u x -p ']],
    [`helm registry login r.example.test -u x -p ${V}`, ['helm registry login r.example.test -u x -p ']],
    [`sudo docker login --username ci -p ${V}`, ['sudo docker login --username ci -p ']],
  ])).toEqual([])
})
test('rule 1: other -p flags and a login without -p stay as they are', () => {
  expect(unchanged(['docker run -p 8080:80 nginx', 'docker compose -p shop up -d',
    'docker login registry.example.test', 'podman run -p 5432:5432 db', 'npm login -p'])).toEqual([])
})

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
test('rule 1: global options before login and a backslash line break before -p do not spare the value', () => {
  expect(hidden([
    [`docker --config ~/.d login -u ci -p ${V} reg.example.test`, ['docker --config ~/.d login -u ci -p ']],
    [`podman --log-level debug login -u x -p ${V} quay.example.test`, ['podman --log-level debug login -u x -p ']],
    [`docker -H tcp://h.test:2375 --tls login -p=${V}`, ['login -p=']],
    [`docker login \\\n  -u ci \\\n  -p ${V} reg.example.test`, ['docker login \\\n  -u ci \\\n  -p ']],
    [`docker login -u ci \\\n-p ${V}`, ['docker login -u ci \\\n-p ']],
  ])).toEqual([])
  expect(unchanged(['docker --context prod run -p 8080:80 nginx', 'docker login r.test \\\n  && docker run -p 80:80 x'])).toEqual([])
})
test('rule 1: a second login after another command on the same line is read too', () => {
  expect(hidden([[`docker login r.test && docker login -u ci -p ${V} r2.test`, ['docker login r.test && docker login -u ci -p ']]])).toEqual([])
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
  expect(unchanged(['GET /api/users?sort=key&order=asc', '/a?orderBy=key', 'GET /v1/items?by=keys#top'])).toEqual([])
})
test('rule 4: what follows =key/ and a name with digits stay hidden', () => {
  expect(hidden([[`x=key/${V}`, ['=key/']], [`GET /a?sort=key&key=${V}`, ['/a?sort=key&key=']]])).toEqual([])
  expect(redact(`/a?${V}=key`)).not.toContain(V)
})

// rule 5: 'KEY_DIR=keys/' hid 'DIR' (the same cause as rule 4: a name of letter runs and separators before '=keys')
test('rule 5: an env name before =keys/ stays readable', () => {
  expect(unchanged(['KEY_DIR=keys/', 'export KEY_DIR=keys/', 'GPG-HOME=keys'])).toEqual([])
  expect(hidden([[`KEY_DIR=keys/${V}`, ['KEY_DIR=keys/']]])).toEqual([])
  expect(redact(`KEY_${V}=keys/`)).not.toContain(V)
})

// rule 6: an XML element named for a secret holding the value (Maven settings.xml and similar)
test('rule 6: <password>v</password> hides the value', () => {
  expect(hidden([
    [`<password>${V}</password>`, ['<password>', '</password>']],
    [`  <server><id>r</id><username>u</username><password>${V}</password></server>`, ['<username>u</username><password>', '</password></server>']],
    [`<ns:ApiKey>${V}</ns:ApiKey>`, ['<ns:ApiKey>']],
    [`<Password>${V}</Password>`, ['<Password>']],
    [`<clientSecret>${V}</clientSecret>`, ['<clientSecret>']],
  ])).toEqual([])
})
test('rule 6: a plain element and an empty secret element stay as they are', () => {
  expect(unchanged(['<timeout>30</timeout>', '<password></password>', '<name>app</name>'])).toEqual([])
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
// (the open tag with attributes or a blank was hidden already with the tag's rest: the prose rule reads 'password ' before it)
test('rule 6: attributes, blanks in the tags, a secret name attribute, several lines, CDATA and a missing close tag do not spare the value', () => {
  expect(hidden([
    [`<password type="plain">${V}</password>`, []],
    [`<password >${V}</password >`, []],
    [`<password note="a>b">${V}</password>`, []],
    [`<string name="api_key">${V}</string>`, ['<string name="api_key">', '</string>']],
    [`<password>\n  ${V}\n</password>`, ['<password>', '</password>']],
    [`<password><![CDATA[${V}]]></password>`, ['<password>']],
    [`<password>${V}`, ['<password>']],
    [`<password>\n\n${V}\nnext`, ['<password>']],
  ])).toEqual([])
  expect(unchanged(['<string name="app_name">Shop</string>', '<password/>'])).toEqual([])
  expect(redact('<string name="api_key"></string>')).toBe('<string name="api_key"></string>')  // (cleanName hid its parts already)
  for (const t of ['use <password> here', 'echo "DB_CONN=<password>"']) expect(redact(t)).toBe(t)  // a placeholder in prose
})
test('rule 6: unclosed values after $ ! # @ or a blank, elements inside attributes, long and unclosed multi-line values are hidden', () => {
  const far = 'x'.repeat(70000)
  expect(hidden([
    [`<password>$${V}`, ['<password>']],
    [`<password>!${V}`, ['<password>']],
    [`<password>#${V}`, ['<password>']],
    [`<password>@${V}`, ['<password>']],
    [`<password> ${V}`, ['<password>']],
    [`<x title="<password>${V}</password>">`, ['<x title="<password>']],
    [`<x title="oops <password>${V}</password>`, ['<x title="oops <password>']],
    [`<password>\n  line one\n  ${V}\n\nafter`, ['<password>', 'after']],
    [`<password><![CDATA[\n${V}`, ['<password>']],
    [`<password>${far}${V}</password>`, ['<password>', '</password>']],
  ])).toEqual([])
  for (const t of ['use <password> here', 'echo "DB_CONN=<password>"', 'see (<password>) below', 'the <password>']) expect(redact(t)).toBe(t)  // placeholders
})
