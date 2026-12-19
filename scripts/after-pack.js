// Firma local gratuita ("ad hoc"). No quita el aviso de "desarrollador no identificado",
// pero sin ella los Mac con chip Apple dicen que la app está dañada y no la abren.
const { execFileSync } = require('child_process')
exports.default = async ({ electronPlatformName, appOutDir, packager }) => {
  if (electronPlatformName !== 'darwin') return
  const app = `${appOutDir}/${packager.appInfo.productFilename}.app`
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
}
