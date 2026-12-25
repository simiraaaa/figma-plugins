/**
 * Local Bridge の「AI に画像を渡さない」で、Figma が書き出した SVG の中の画像を塗りつぶす。
 *
 * 画像のほかの要素 (文字・図形・重なりの順) は残るので、これを描けば画像の所だけが灰色の画面になる。
 */

const MASK_COLOR = "#c8c8c8";
const IMAGE_TAG = "<image";

/** 属性を 1 つ外す。画像の中身は数 MB あるので、正規表現でなく indexOf で範囲を決める */
function withoutAttribute(attributes: string, name: string): string {
  const start = attributes.indexOf(`${name}="`);
  if (start === -1) return attributes;
  const end = attributes.indexOf('"', start + name.length + 2);
  return end === -1 ? attributes : attributes.slice(0, start).trimEnd() + attributes.slice(end + 1);
}

/**
 * SVG の <image> を、同じ大きさの灰色の <rect> に置き換える (<use> や <pattern> からはそのまま参照できる)。
 * 置き換えられない形の画像が残るなら、画像の中身を渡さないために throw する
 */
export function maskSvgImages(svg: string): string {
  const parts: string[] = [];
  let pos = 0;
  for (let start = svg.indexOf(IMAGE_TAG); start !== -1; start = svg.indexOf(IMAGE_TAG, pos)) {
    const end = svg.indexOf(">", start);
    if (end === -1) throw new Error("SVG の画像を塗りつぶせない (<image> が閉じていない)");
    let attributes = svg.slice(start + IMAGE_TAG.length, end);
    for (const name of ["xlink:href", "href", "preserveAspectRatio"]) attributes = withoutAttribute(attributes, name);
    parts.push(svg.slice(pos, start), `<rect fill="${MASK_COLOR}"${attributes}>`);
    pos = end + 1;
  }
  parts.push(svg.slice(pos));
  const masked = parts.join("").split("</image>").join("</rect>");
  // 画像の中身は data: の URL で入る。<feImage> や CSS の url() など、上で扱わない形で残っていないかを見る
  if (masked.includes("data:")) throw new Error("SVG の画像を塗りつぶせない (<image> でない形の画像がある)");
  return masked;
}
