(function (root, factory) {
    const api = factory();
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    root.playbackErrorUtils = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const codecErrorDetails = new Set([
        'bufferAddCodecError',
        'bufferAddAudioCodecError',
        'bufferAddVideoCodecError',
        'audioCodecError',
        'videoCodecError',
        'codecError',
        'manifestIncompatibleCodecsError'
    ]);

    function isCodecRelatedError(details) {
        if (!details) return false;
        const normalized = String(details).toLowerCase();
        if (codecErrorDetails.has(details)) return true;
        return normalized.includes('codec') || normalized.includes('incompatible');
    }

    return {
        isCodecRelatedError
    };
});
