// Captured once from the redaction before the U8 rule (commit de5e49b1): every ASCII input with an '@' (no 'xn--') of fixtures/secret_cases.ts, the shared
// key word cases and a few e-mail shapes, with its output then. redact_lang_unsafe.test.ts checks that the output is byte-identical now. Values are invented.
export default [
 [
  "@git.example.com/o/r.git",
  "@git.example.com/o/r.git"
 ],
 [
  "@cache.internal.example",
  "@cache.internal.example"
 ],
 [
  "docker pull ghcr.io/o/app@sha256:",
  "docker pull ghcr.io/o/app@sha256:"
 ],
 [
  "npm i @anthropic-ai/claude-code@2.1.300",
  "npm i @anthropic-ai/claude-code@2.1.300"
 ],
 [
  "git@github.com:ce-dot-net/ce-claude-marketplace.git",
  "git@github.com:ce-dot-net/ce-claude-marketplace.git"
 ],
 [
  "mail dev@example.com about it",
  "mail dev@example.com about it"
 ],
 [
  "@",
  "@"
 ],
 [
  "First.Last@mail.",
  "First.Last@mail."
 ],
 [
  "Ops.Team@",
  "Ops.Team@"
 ],
 [
  "to: x1@",
  "to: x1@"
 ],
 [
  ", y2@",
  ", y2@"
 ],
 [
  "ubuntu@ec2-",
  "ubuntu@ec2-"
 ],
 [
  "@users.noreply.github.com",
  "@users.noreply.github.com"
 ],
 [
  "@intranet",
  "@intranet"
 ],
 [
  "max.mustermann@firma.de",
  "[redacted:email]"
 ],
 [
  "git@github.com:org/repo.git",
  "git@github.com:org/repo.git"
 ],
 [
  "git clone ssh://git@github.com/org/repo.git",
  "git clone ssh://[redacted]@github.com/org/repo.git"
 ],
 [
  "scp dist.tgz deploy@build.",
  "scp dist.tgz deploy@build."
 ],
 [
  "@Override",
  "@Override"
 ],
 [
  "@decorator(x)",
  "@decorator(x)"
 ],
 [
  "npm i @types/node @scope/pkg",
  "npm i @types/node @scope/pkg"
 ],
 [
  "pkg@1.2.3",
  "pkg@1.2.3"
 ],
 [
  "pkg@latest left-pad@next",
  "pkg@latest left-pad@next"
 ],
 [
  "docker pull image@sha256:",
  "docker pull image@sha256:"
 ],
 [
  "foo@bar",
  "foo@bar"
 ],
 [
  "@media screen and (max-width: 600px)",
  "@media screen and (max-width: 600px)"
 ],
 [
  "@cache.",
  "@cache."
 ],
 [
  "dev@example.com",
  "dev@example.com"
 ],
 [
  "ops@mail.example.org",
  "ops@mail.example.org"
 ],
 [
  "a@b.test",
  "a@b.test"
 ],
 [
  "x@y.invalid",
  "x@y.invalid"
 ],
 [
  "root@box.localhost",
  "root@box.localhost"
 ],
 [
  "u@host.example",
  "u@host.example"
 ],
 [
  "logo@2x.png",
  "logo@2x.png"
 ],
 [
  "src=\"icon@3x.webp\"",
  "src=\"icon@3x.webp\""
 ],
 [
  "backup@2026.tar.gz",
  "backup@2026.tar.gz"
 ],
 [
  "img@1.5x.jpg",
  "img@1.5x.jpg"
 ],
 [
  "q@k.transpose(x)",
  "q@k.transpose(x)"
 ],
 [
  "m@k.items[0]",
  "m@k.items[0]"
 ],
 [
  "sprite@2x.avif",
  "sprite@2x.avif"
 ],
 [
  "hero@1.5x.heic",
  "hero@1.5x.heic"
 ],
 [
  "x@y.name(arg)",
  "x@y.name(arg)"
 ],
 [
  "docker pull ghcr.io/o/app@sha256:1b017d3fe565ace9d256a194b74954e1a744efe2446a59daa63e9622a9b30956",
  "docker pull ghcr.io/o/app@sha256:1b017d3fe565ace9d256a194b74954e1a744efe2446a59daa63e9622a9b30956"
 ],
 [
  "scp dist.tgz deploy@build.78rqtn.com:/srv/app/",
  "scp dist.tgz deploy@build.78rqtn.com:/srv/app/"
 ],
 [
  "docker pull image@sha256:d04ce7b61bd4b827b2efecf3f883faff9b91d3a5bf84aff61300cfcb26cfd469",
  "docker pull image@sha256:d04ce7b61bd4b827b2efecf3f883faff9b91d3a5bf84aff61300cfcb26cfd469"
 ],
 [
  "redis user:pw3423kl@cache.f4m6qs.com",
  "redis user:[redacted:url-cred]@cache.f4m6qs.com"
 ],
 [
  "contact rg0g3t2l@hpextwi.com for access",
  "contact [redacted:email] for access"
 ],
 [
  "rg0g3t2l@hpextwi.com",
  "[redacted:email]"
 ],
 [
  "cc: e6g0u+y3mx@ijcgs7c.io",
  "cc: [redacted:email]"
 ],
 [
  "e6g0u+y3mx@ijcgs7c.io",
  "[redacted:email]"
 ],
 [
  "from First.Last@mail.d9g0e8y.co.uk",
  "from [redacted:email]"
 ],
 [
  "First.Last@mail.d9g0e8y.co.uk",
  "[redacted:email]"
 ],
 [
  "Reply-To: Ops.Team@m1yp3l.ORG",
  "Reply-To: [redacted:email]"
 ],
 [
  "Ops.Team@m1yp3l.ORG",
  "[redacted:email]"
 ],
 [
  "{\"author\": \"jumhkly0@n07f5ud.com\", \"x\": 1}",
  "{\"author\": \"[redacted:email]\", \"x\": 1}"
 ],
 [
  "jumhkly0@n07f5ud.com",
  "[redacted:email]"
 ],
 [
  "<a href=\"mailto:qmnozvzb@fy6qcfs.com\">mail</a>",
  "<a href=\"mailto:[redacted:email]\">mail</a>"
 ],
 [
  "qmnozvzb@fy6qcfs.com",
  "[redacted:email]"
 ],
 [
  "Author: Dev One <ub8juzvj@ur0uy3o.com>",
  "Author: Dev One <[redacted:email]>"
 ],
 [
  "ub8juzvj@ur0uy3o.com",
  "[redacted:email]"
 ],
 [
  "to: x1@3dqa0h.de, oe2pzgty@s7oql8o.com, y2@bksg2r.de",
  "to: [redacted:email], [redacted:email], [redacted:email]"
 ],
 [
  "oe2pzgty@s7oql8o.com",
  "[redacted:email]"
 ],
 [
  "ssh ubuntu@ec2-19-74-21-11.compute.knmryy.com uptime",
  "ssh [redacted:email] uptime"
 ],
 [
  "ubuntu@ec2-19-74-21-11.compute.knmryy.com",
  "[redacted:email]"
 ],
 [
  "Co-authored-by: bot <5626971+1dmljp@users.noreply.github.com>",
  "Co-authored-by: bot <[redacted:email]>"
 ],
 [
  "5626971+1dmljp@users.noreply.github.com",
  "[redacted:email]"
 ],
 [
  "\"mail\": \"wuy8n3@intranet\"",
  "\"mail\": \"[redacted:email]\""
 ],
 [
  "wuy8n3@intranet",
  "wuy8n3@intranet"
 ],
 [
  "Kontakt: zua5.l3p@o7t0c4.de(Vertrieb)",
  "Kontakt: [redacted:email](Vertrieb)"
 ],
 [
  "zua5.l3p@o7t0c4.de",
  "[redacted:email]"
 ],
 [
  "siehe 3x3z@hfd0mc.io[1]",
  "siehe [redacted:email][1]"
 ],
 [
  "3x3z@hfd0mc.io",
  "[redacted:email]"
 ],
 [
  "email2: max.mustermann@firma.de",
  "email2: [redacted:email]"
 ],
 [
  "clone https://deploy:k7858clb8npYeaXU@git.example.com/o/r.git",
  "clone https://[redacted]@git.example.com/o/r.git"
 ],
 [
  "redis cache at admin:pwL5soy8RKa6@cache.internal.example",
  "redis cache at admin:[redacted:url-cred]@cache.internal.example"
 ],
 [
  "chave: f@ke!Pw#42x",
  "chave: f@ke!Pw#42x"
 ],
 [
  "{\"klucz\": \"f@ke!Pw#42x\"}",
  "{\"klucz\": \"f@ke!Pw#42x\"}"
 ],
 [
  "chiave: f@ke!Pw#42x",
  "chiave: f@ke!Pw#42x"
 ],
 [
  "kata sandi: f@ke!Pw#42x",
  "kata sandi: [redacted]"
 ],
 [
  "mail me at a.b-c@ficta-mail.com.",
  "mail me at [redacted:email]."
 ],
 [
  "x@y.transpose(a)",
  "x@y.transpose(a)"
 ],
 [
  "git@github.com:org/x.git",
  "git@github.com:org/x.git"
 ],
 [
  "user@example.com",
  "user@example.com"
 ],
 [
  "first.last+tag@sub.ficta.co.uk;",
  "[redacted:email];"
 ],
 [
  "https://u:p@h.ficta.test/x",
  "https://[redacted]@h.ficta.test/x"
 ],
 [
  "a@b.cd(",
  "[redacted:email]("
 ],
 [
  "mailto:x@ficta.org",
  "mailto:[redacted:email]"
 ],
 [
  "ZQ@FICTA.ORG",
  "[redacted:email]"
 ],
 [
  "user@host:8080",
  "user@host:8080"
 ],
 [
  "zoe+test@ficta-mail.com.",
  "[redacted:email]."
 ],
 [
  "c@d.museum[0]",
  "c@d.museum[0]"
 ]
] as [string, string][]
