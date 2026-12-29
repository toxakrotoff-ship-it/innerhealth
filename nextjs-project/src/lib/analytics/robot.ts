// Use only the server-observed header. An unknown client is not evidence of a robot.
const automated = /headlesschrome|(google|bing|yandex|duckduck|gpt|apple|baidu|bytespider|telegram|twitter|petal|semrush|ahrefs|mj12|claude|dot|slack|discord|amazon|cc)bot\b|crawler|spider|lighthouse|yandex(metrika|renderresources|images|direct)|meta-externalagent|facebookexternalhit|vkshare|pagespeed insights/i

export function isRobot(userAgent?: string | null): boolean {
  return !!userAgent && automated.test(userAgent)
}
