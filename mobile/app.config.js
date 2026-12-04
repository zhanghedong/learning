// app.json 是正式 iPad 配置；仅在已授权的临时验证中允许 iPhone。
module.exports = ({ config }) => ({
  ...config,
  extra: { ...config.extra, allowLocalApi: process.env.REVIEW_ALLOW_LOCAL_API === '1' },
  ios: {
    ...config.ios,
    infoPlist: {
      ...config.ios.infoPlist,
      ...(process.env.REVIEW_ALLOW_LOCAL_API === '1' ? { NSAppTransportSecurity: { NSAllowsLocalNetworking: true } } : {}),
    },
    isTabletOnly: process.env.REVIEW_ALLOW_IPHONE === '1' ? false : config.ios.isTabletOnly,
  },
});
