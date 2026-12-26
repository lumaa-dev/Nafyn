export interface AnimatedCoverVideo {
    /** HLS playlist with every size, for Apple devices */
    hls: string,
    /** H.264 MP4, for everything else */
    mp4: string
}

/** The animated cover of an album. Silent videos of about 20-30 seconds, made to loop. */
export interface AnimatedCover {
    /** 1:1 */
    square: AnimatedCoverVideo | null,
    /** 3:4 */
    vertical: AnimatedCoverVideo | null
}
