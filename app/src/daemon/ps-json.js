'use strict';

// PowerShell source for "this, as one line of JSON in plain ASCII". PowerShell writes its output in the console's old
// code page, which turns some characters into control characters or straight quotes: one of them in one command line
// and JSON.parse refuses the whole answer. Every question whose answer can hold other people's text goes through here.
const asciiJson = (source) => `[regex]::Replace((${source} | ConvertTo-Json -Compress), '[^ -~]', { '\\u{0:x4}' -f [int][char]$args[0].Value })`;

module.exports = { asciiJson };
