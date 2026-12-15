// إشارات Next (redirect/notFound) — تُرمى ولا تُبتلع كأخطاء أقسام.
export class NextControl extends Error {
  constructor(public kind: string, public target?: string) {
    super(`NEXT_${kind}${target ? ` ${target}` : ""}`);
  }
}
