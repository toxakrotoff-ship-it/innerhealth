import Image, { getImageProps } from 'next/image'
import { useId } from 'react'
import { assets } from './products'
import { wholesaleImageLoader } from './image-loader'

const sticks = getImageProps({
  loader: wholesaleImageLoader,
  src: assets + '/img/IH_Broth_Sticks_28.png',
  width: 192,
  height: 192,
  alt: '',
})
export const pictures = [
  'IH_Beef105_Claret_v3.png',
  'IH_Beef210_Claret_v3.png',
  'IH_Chicken210_Claret_v3.png',
  'IH_Sticks_Claret_v3.png',
  'IH_Collagen_II_Final.png',
  'IH_v3_Cappuccino.png',
  'IH_v4_Lemon_Lime.png',
  'IH_v4_Ultra_Pure.png',
  'IH_Maca_02.png',
  'IH_Trametes_Walnut_90.webp',
  'IH_Trametes_Walnut_100.webp',
  'IH_Reishi_Walnut_v3_90.webp',
  'IH_Reishi_Walnut_v3_100.webp',
  'IH_Chanterelles_Walnut_90.webp',
  'IH_Cordyceps_Walnut_v2_90.webp',
  'IH_Cordyceps_Walnut_v2_100.webp',
  'IH_LionsMane_Walnut_v2_100.webp',
  'IH_LionsMane_Walnut_v2_90.webp',
  'IH_Duo_Walnut_v2_90.webp',
  'IH_Duo_Walnut_v2_100.webp',
]
type PhotoProps = { photo: number | null; image: string | null }
export function imageSource({ photo, image }: Partial<PhotoProps>) {
  return image ?? (photo != null ? assets + '/img/' + pictures[photo] : null)
}

export function ProductPhoto({ photo, image, title }: PhotoProps & { title: string }) {
  const src = imageSource({ photo, image })
  if (!src) return <span className="big no-photo">INNER HEALTH</span>
  return (
    <Image
      loader={wholesaleImageLoader}
      className="big still"
      alt={title}
      src={src}
      style={image ? { objectFit: 'contain' } : undefined}
      width={840}
      height={840}
      sizes="(max-width:740px) 70vw, 423px"
    />
  )
}

// The source thumbnails have different framing. Clip each pack using its v37 silhouette.
type Frame = [number, number, number, number, string]
const beef: Frame = [
    125,
    90,
    339,
    150,
    'M51 106 Q49 92 59 92 Q122 88 194 93 Q201 93 199 106 L198 108 Q202 108 200 126 Q188 259 189 331 Q189 337 184 337 Q125 342 65 336 Q59 336 60 329 Q58 228 50 125 L50 110 53 107Z',
  ],
  box: Frame = [413, 348, 933, 684, 'M72 368L118 351L752 349L755 352V888L714 932L74 927L72 924Z'],
  white: Frame = [
    152,
    64,
    355,
    168,
    'M68 81 Q67 64 79 64 H226 Q236 65 236 81 L233 83 236 85 Q228 235 227 313 Q226 346 219 347 Q150 362 88 348 Q81 348 80 339 L68 85 71 83Z',
  ],
  maca: Frame = [
    205,
    47,
    283,
    161,
    'M131 86V56C132 44 274 44 278 56V86L271 91V98Q284 103 285 116V256Q285 272 268 277Q213 289 143 278Q126 275 126 258L125 115Q125 105 137 98V91Z',
  ],
  bottle: Frame = [
    150,
    106,
    371,
    129,
    'M102 135V113Q103 106 151 106Q199 107 199 113V135L193 136V151Q214 160 215 174V348Q215 370 171 370Q88 374 87 350V174Q87 162 109 151V136Z',
  ],
  collagen: Frame = [
    152,
    105,
    376,
    132,
    'M103 135V113Q104 105 152 105Q201 106 201 113V135L195 136V151Q218 161 218 175V353Q218 376 163 376Q87 378 87 353V175Q88 162 109 151V136Z',
  ],
  pouch: Frame = [
    144,
    76,
    360,
    162,
    'M63 92 Q62 76 71 76H214Q224 76 224 92L221 94 225 96 Q219 255 216 329 Q215 353 208 353 Q148 367 81 354 Q74 354 74 341L63 97 66 94Z',
  ],
  duo: Frame = [
    146,
    84,
    374,
    165,
    'M64 100Q63 84 73 84H218Q228 84 228 100L225 102 228 104 Q223 268 218 348Q217 365 211 366Q149 381 82 367Q76 367 76 355L64 104 67 102Z',
  ]

const frames: Frame[] = [
  beef,
  beef,
  beef,
  box,
  collagen,
  white,
  white,
  white,
  maca,
  bottle,
  pouch,
  collagen,
  pouch,
  bottle,
  bottle,
  pouch,
  pouch,
  bottle,
  bottle,
  duo,
]
export function Thumbnail({ photo: i, image }: PhotoProps) {
  const key = useId()
  if (image)
    return (
      <Image
        loader={wholesaleImageLoader}
        className="thumb"
        alt=""
        width={72}
        height={78}
        style={{ objectFit: 'contain' }}
        src={image}
      />
    )
  if (i == null)
    return (
      <span className="thumb no-photo" aria-hidden="true">
        IH
      </span>
    )
  const [cx, top, bottom, w, path] = frames[i]
  const dx = i === 11 ? -1 : 0,
    dy = { 6: -1, 7: -2, 10: 1, 11: -1 }[i] || 0
  const scale = Math.min(255 / (bottom - top), 222 / w)
  const factor =
    i === 3 ? 1.11 : i < 3 ? 0.94 : i === 8 ? 0.91 : [9, 11, 13, 14, 17, 18].includes(i) ? 0.96 : 1
  const [src, width, height] =
    i === 3
      ? [sticks.props.src, 1254, 1254]
      : i === 8
        ? [assets + '/img/maca-slide.jpg', 620, 349]
        : [assets + '/img/' + i + '.webp', 300, 400]
  return (
    <svg
      className="thumb still"
      viewBox="0 0 300 300"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <clipPath id={key}>
          <path d={path} transform={`translate(${dx} ${dy})`} />
        </clipPath>
      </defs>
      <g transform={`translate(150 270) scale(${factor})`}>
        <ellipse
          cy="-2"
          rx={w * scale * 0.56}
          ry="9"
          fill="#39281b"
          opacity=".38"
          style={{ filter: 'blur(4px)' }}
        />
        <g transform={`scale(${scale}) translate(${-cx - dx} ${-bottom - dy})`}>
          <g clipPath={`url(#${key})`}>
            <image href={String(src)} width={width} height={height} />
          </g>
        </g>
      </g>
    </svg>
  )
}
