'use strict';
// 打包 Mac 软件的最后一步：用本机的临时签名重新签一遍。没有苹果开发者账号，但完全没有有效签名的软件在 M 系列芯片上打不开。
const path = require('path');
const { execFileSync } = require('child_process');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  // 文件上带着访达的附加信息时 codesign 会拒绝
  execFileSync('/usr/bin/xattr', ['-cr', app], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
};
