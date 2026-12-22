import KinoraReporter from '../../reporter/src/index'

// CI only takes the balanced split: the nightly workflow is what uploads this suite.
export default class BalanceReporter extends KinoraReporter {
  override async onEnd(): Promise<undefined> {}
}
