export const getPlannedRouteOrder = (routeData = {}) => {
  const order = Array.isArray(routeData.order) ? routeData.order : [];
  const legacyOrder = Array.isArray(routeData.recurringRouteOrder) ? routeData.recurringRouteOrder : [];
  return order.length ? order : legacyOrder;
};

export const getPlannedRouteRssIds = (routeData = {}, orderOverride = null) => {
  const order = Array.isArray(orderOverride) ? orderOverride : getPlannedRouteOrder(routeData);
  const ids = [
    ...order.map((item) => item?.recurringServiceStopId),
    ...(Array.isArray(routeData.rssIds) ? routeData.rssIds : []),
  ];
  return [...new Set(ids.filter((id) => typeof id === "string" && id.trim().length > 0))];
};
