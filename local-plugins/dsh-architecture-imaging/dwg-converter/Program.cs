using System;
using System.IO;
using System.Text;
using System.Text.Json;
using ACadSharp;
using ACadSharp.Entities;
using ACadSharp.IO;
using ACadSharp.Tables;
using ACadSharp.Types.Units;
using CSMath;

// Only the workbench's world-space triangle meshes are accepted for writing.
if (args.Length != 3 || (args[0] != "write" && args[0] != "read"))
    return 2;

try
{
    Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
    using var output = new FileStream(args[2], FileMode.CreateNew, FileAccess.Write);
    if (args[0] == "read")
    {
        DxfWriter.Write(output, DwgReader.Read(args[1]), false);
        return 0;
    }
    var document = new CadDocument(ACadVersion.AC1032);
    document.Header.InsUnits = UnitsType.Meters;
    using var input = File.OpenRead(args[1]);
    var options = new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
    await foreach (var part in JsonSerializer.DeserializeAsyncEnumerable<MeshPart>(input, options))
    {
        var layer = new Layer(part.Layer);
        document.Layers.Add(layer);
        XYZ Corner(int index)
        {
            var vertex = part.Vertices[index];
            return new XYZ(vertex[0], vertex[1], vertex[2]);
        }
        foreach (var triangle in part.Triangles)
        {
            var last = Corner(triangle[2]);
            document.Entities.Add(new Face3D {
                Layer = layer, FirstCorner = Corner(triangle[0]), SecondCorner = Corner(triangle[1]),
                ThirdCorner = last, FourthCorner = last
            });
        }
    }
    DwgWriter.Write(output, document);
    return 0;
}
catch (Exception error)
{
    Console.Error.WriteLine(error.Message);
    return 1;
}

record MeshPart(string Layer, double[][] Vertices, int[][] Triangles);
