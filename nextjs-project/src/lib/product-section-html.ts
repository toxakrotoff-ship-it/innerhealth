// Only the product name is an H1. Leave the editor's stored HTML untouched.
export function productSectionHtml(html: string): string {
  return html.replace(/<(\/?)[hH]1(?=[\s>])/g, '<$1h2')
}
