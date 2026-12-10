// app.json 是正式 iPad/Android Pad 配置；自动按构建环境解析默认 API 地址。
module.exports = ({ config }) => {
  const allowLocalApi = process.env.REVIEW_ALLOW_LOCAL_API === '1';
  const defaultApiUrl =
    process.env.EXPO_PUBLIC_API_URL?.trim() ||
    (allowLocalApi ? 'http://127.0.0.1:3108' : 'https://review.studynote.me');

  return {
    ...config,
    extra: {
      ...config.extra,
      allowLocalApi,
      defaultApiUrl,
      buildRevision: process.env.REVIEW_BUILD_REVISION?.trim(),
    },
    ios: {
      ...config.ios,
      infoPlist: {
        ...config.ios.infoPlist,
        ...(allowLocalApi ? { NSAppTransportSecurity: { NSAllowsLocalNetworking: true } } : {}),
      },
      isTabletOnly: process.env.REVIEW_ALLOW_IPHONE === '1' ? false : config.ios.isTabletOnly,
    },
  };
};
