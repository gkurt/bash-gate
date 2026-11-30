---
packages:
  bash-gate: patch
---

### A locale that isn't UTF-8 changes how Bash reads code

Bash reads code a character at a time in the locale it's in. In BIG5, Shift JIS or GBK a character's second byte may
be a backslash, so after `LC_ALL=zh_TW.BIG5`, a string such as `"両\"; cmd; #"` ends at the first quote and `cmd` runs,
where the parser read one string. Setting `LC_ALL`, `LC_CTYPE` or `LANG` to anything but the C locale or a UTF-8 one
is now a `sensitive-variable` finding, and so is setting `LOCPATH`, which names where locales are loaded from.
`LC_ALL=C sort` and `LANG=en_US.UTF-8` are as before.
