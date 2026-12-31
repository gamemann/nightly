export declare function materialImage(file: string, materialName: string): { bytes: Buffer; mime: string; color?: undefined } | { color: number[]; bytes?: undefined } | null
export declare function propMatch(side: 'original' | 'converted', name: string): (node: unknown) => boolean
export declare function sliceProp(file: string, match: (node: unknown) => boolean): Buffer | null
