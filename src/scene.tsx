const Scene = () => {
    return (
      <div className="top-0 left-0 w-full h-full">
        <canvas id="canvas-render" className=""></canvas>
        {/* Soft vignette: free (CSS, no extra render pass) and frames the island */}
        <div
          aria-hidden
          className="pointer-events-none fixed inset-0"
          style={{
            background:
              'radial-gradient(ellipse at 50% 45%, rgba(0,0,0,0) 55%, rgba(10,14,40,0.28) 100%)'
          }}
        />
      </div>
    );
  };


  export default Scene;
