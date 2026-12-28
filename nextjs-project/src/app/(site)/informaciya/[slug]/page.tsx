import { PostPage, generatePostMetadata } from '@/components/site/post-page'

export const generateMetadata = generatePostMetadata

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  return <PostPage params={params} section="article" />
}
