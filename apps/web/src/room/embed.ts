// Vidstack's own patterns. Such a source is the provider's iframe player, which may carry nothing on top of it.
const EMBED = /(?:youtu\.be|youtube|youtube\.com|youtube-nocookie\.com)(?:\/shorts)?\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|)(?:\w|-){11}|vimeo(?:\.com|)\/(?:video\/)?\d+/;
export const isEmbedSource = (src: string) => EMBED.test(src);
