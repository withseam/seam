# @withseam/mailpit

Set up and verify messages in an isolated Mailpit instance. Use
`mailpitSchema` for typed manifests and allow the test endpoint explicitly.
The example below uses a separate adapter name, `mail`, for the mailbox.

```ts
import { createSeam, defineStore } from "@withseam/core"
import { mailpitSchema, mailpitStore } from "@withseam/mailpit"

const mail = defineStore("mail", mailpitSchema)
const seam = createSeam({
  stores: { mail: mailpitStore({ url: "http://127.0.0.1:8025" }) },
  targets: [{ system: "mailpit", endpoint: "127.0.0.1:8025" }],
})
```

Declare entries against `mail.messages`. A fixture requires an explicit
sender (`from`) and recipient list (`to`). Capture the application's action
window for assertions on new messages. Set `maxMessages` to match the
Mailpit server's `--max` configuration, including `0` for unlimited. Seam
refuses reads at capacity because older messages may have been pruned.

- [Mail and database recipe](https://github.com/withseam/seam/blob/main/docs/recipes.md#check-a-row-and-its-welcome-email)
- [Signup flow example](https://github.com/withseam/seam/tree/main/examples/signup-flow)
- [Package installation](https://github.com/withseam/seam/blob/main/docs/packages.md)
