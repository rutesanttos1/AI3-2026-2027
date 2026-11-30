'use strict';

const API_FORMULARIO = 'http://localhost:3000/v1';

let formularioReporta;
let mensagemFormulario;
let candidatosFormulario = [];

// ======================================================
// 1. MENSAGENS
// ======================================================

function mostrarMensagem(texto, tipo = 'info') {
  if (!mensagemFormulario) {
    mensagemFormulario = document.createElement('p');
    mensagemFormulario.id = 'mensagem-formulario';
    formularioReporta?.appendChild(mensagemFormulario);
  }

  mensagemFormulario.textContent = texto;
  mensagemFormulario.dataset.tipo = tipo;
}

// ======================================================
// 2. IDENTIFICAR CIDADÃO
// ======================================================

async function obterCidadao() {
  let cidadao = await lerMeta('cidadao');

  if (!cidadao) {
    cidadao = crypto.randomUUID();
    await guardarMeta('cidadao', cidadao);
  }

  return cidadao;
}

// ======================================================
// 3. REDUZIR FOTOGRAFIA
// ======================================================

async function reduzirFotografia(ficheiro) {
  if (!ficheiro) return null;

  if (!ficheiro.type.startsWith('image/')) {
    throw new Error('O ficheiro selecionado não é uma imagem.');
  }

  const imagem = new Image();
  const url = URL.createObjectURL(ficheiro);

  try {
    await new Promise((resolve, reject) => {
      imagem.onload = resolve;
      imagem.onerror = reject;
      imagem.src = url;
    });

    const canvas = document.createElement('canvas');
    const limite = 1600;

    const escala = Math.min(
      1,
      limite / Math.max(imagem.width, imagem.height)
    );

    canvas.width = Math.round(imagem.width * escala);
    canvas.height = Math.round(imagem.height * escala);

    const contexto = canvas.getContext('2d');

    contexto.drawImage(
      imagem,
      0,
      0,
      canvas.width,
      canvas.height
    );

    let qualidade = 0.85;
    let blob;

    do {
      blob = await new Promise(resolve => {
        canvas.toBlob(resolve, 'image/jpeg', qualidade);
      });

      qualidade -= 0.1;
    } while (blob && blob.size > 300 * 1024 && qualidade >= 0.35);

    if (!blob || blob.size > 300 * 1024) {
      throw new Error(
        'Não foi possível reduzir a fotografia para 300 KB.'
      );
    }

    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ======================================================
// 4. LOCALIZAÇÃO GPS
// ======================================================

async function obterLocalizacao() {
  if (!navigator.geolocation) {
    throw new Error('O navegador não suporta geolocalização.');
  }

  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      posicao => {
        resolve({
          lat: posicao.coords.latitude,
          lng: posicao.coords.longitude,
          precisao: Math.round(posicao.coords.accuracy)
        });
      },
      erro => {
        reject(new Error(
          erro.code === 1
            ? 'Autorização de localização recusada.'
            : 'Não foi possível obter a localização.'
        ));
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0
      }
    );
  });
}

// ======================================================
// 5. PROCURAR OCORRÊNCIAS SEMELHANTES
// ======================================================

async function pedirSemelhantes(categoria, localizacao) {
  const url = new URL(
    `${API_FORMULARIO}/ocorrencias/semelhantes`
  );

  url.searchParams.set('categoria', categoria);
  url.searchParams.set('lat', localizacao.lat);
  url.searchParams.set('lng', localizacao.lng);

  const resposta = await fetch(url);

  if (!resposta.ok) {
    throw new Error(
      'Não foi possível procurar ocorrências semelhantes.'
    );
  }

  const dados = await resposta.json();

  return (dados.candidatas || []).map(c => {
    const ocorrencia = c.ocorrencia || c;

    const id =
      ocorrencia.id ||
      ocorrencia.ocorrenciaId ||
      c.ocorrenciaId ||
      c.id;

    return {
      ...ocorrencia,
      id,
      ocorrenciaId: id,
      distancia: c.distancia
    };
  }).filter(c => c.id);
}

// ======================================================
// 6. MOSTRAR CANDIDATAS
// ======================================================

function mostrarCandidatas(candidatas, aoEscolher) {
  document.getElementById('candidatas')?.remove();

  const caixa = document.createElement('section');
  caixa.id = 'candidatas';

  const titulo = document.createElement('h3');
  titulo.textContent = 'Encontrámos ocorrências próximas';
  caixa.appendChild(titulo);

  candidatas.forEach(candidata => {
    const artigo = document.createElement('article');

    const descricao = document.createElement('p');
    descricao.textContent =
      candidata.descricao || 'Ocorrência comunicada';

    const distancia = document.createElement('p');
    distancia.textContent =
      `Distância: ${candidata.distancia ?? 'Desconhecida'} metros`;

    const esta = document.createElement('button');
    esta.type = 'button';
    esta.textContent = 'É esta';

    esta.addEventListener('click', () => {
      esta.disabled = true;
      aoEscolher('reforco', candidata);
    });

    const outra = document.createElement('button');
    outra.type = 'button';
    outra.textContent = 'É outra';

    outra.addEventListener('click', () => {
      outra.disabled = true;
      aoEscolher('outra', candidata);
    });

    artigo.append(descricao, distancia, esta, outra);
    caixa.appendChild(artigo);
  });

  formularioReporta.appendChild(caixa);
}

// ======================================================
// 7. GUARDAR COMUNICAÇÃO
// ======================================================

async function guardarComunicacao(
  tipo,
  dados,
  cidadao,
  fotografia,
  candidata = null
) {
  let ocorrenciaId = null;

  if (tipo === 'reforco') {
    ocorrenciaId =
      candidata?.id ||
      candidata?.ocorrenciaId;

    if (!ocorrenciaId) {
      throw new Error(
        'Não foi possível identificar a ocorrência a reforçar.'
      );
    }

    // Guardar também o ID dentro dos dados
    dados = {
      ...dados,
      ocorrenciaId
    };
  }

  if (tipo === 'ocorrencia' && candidata) {
    const idRecusado =
      candidata.id || candidata.ocorrenciaId;

    if (idRecusado) {
      dados = {
        ...dados,
        recusadas: [idRecusado]
      };
    }
  }

  const pendente = {
    tipo: tipo,
    dados: dados,
    fotografia: fotografia,
    ocorrenciaId: ocorrenciaId
  };

  await acrescentarPendente(pendente, cidadao);

  mostrarMensagem(
    navigator.onLine
      ? 'Comunicação guardada. A sincronização será iniciada.'
      : 'Comunicação guardada no dispositivo. Será enviada quando houver ligação.',
    'sucesso'
  );

  await pedirSync();
}

// ======================================================
// 8. INICIALIZAR FORMULÁRIO
// ======================================================

document.addEventListener('DOMContentLoaded', () => {
  formularioReporta = document.getElementById('formulario');

  if (!formularioReporta) return;

  formularioReporta.addEventListener('submit', async evento => {
    evento.preventDefault();

    try {
      mostrarMensagem('A preparar comunicação...');

      const categoria =
        formularioReporta.elements.namedItem('categoria')?.value;

      const descricao =
        formularioReporta.elements.namedItem('descricao')?.value.trim();

      const ficheiro =
        formularioReporta.elements.namedItem('fotografia')?.files?.[0] ||
        formularioReporta.elements.namedItem('foto')?.files?.[0] ||
        null;

      if (!categoria) {
        throw new Error('Seleciona uma categoria.');
      }

      if (!descricao || descricao.length < 10 || descricao.length > 500) {
        throw new Error(
          'A descrição deve ter entre 10 e 500 caracteres.'
        );
      }

      const cidadao = await obterCidadao();

      mostrarMensagem('A obter localização...');

      const localizacao = await obterLocalizacao();

      let fotografia = null;

      if (ficheiro) {
        mostrarMensagem('A reduzir fotografia...');
        fotografia = await reduzirFotografia(ficheiro);
      }

      const dados = {
        categoria,
        descricao,
        localizacao
      };

      // MODO OFFLINE
      if (!navigator.onLine) {
        await guardarComunicacao(
          'ocorrencia',
          dados,
          cidadao,
          fotografia
        );

        formularioReporta.reset();
        return;
      }

      // PROCURAR OCORRÊNCIAS SEMELHANTES
      mostrarMensagem('A procurar ocorrências semelhantes...');

      try {
        candidatosFormulario = await pedirSemelhantes(
          categoria,
          localizacao
        );
      } catch (erro) {
        candidatosFormulario = [];
      }

      // EXISTEM CANDIDATAS
      if (candidatosFormulario.length > 0) {
        mostrarCandidatas(
          candidatosFormulario,

          async (escolha, candidata) => {
            try {
              if (escolha === 'reforco') {
                await guardarComunicacao(
                  'reforco',
                  {},
                  cidadao,
                  null,
                  candidata
                );
              } else {
                await guardarComunicacao(
                  'ocorrencia',
                  dados,
                  cidadao,
                  fotografia,
                  candidata
                );
              }

              formularioReporta.reset();
              document.getElementById('candidatas')?.remove();

            } catch (erro) {
              mostrarMensagem(erro.message, 'erro');
            }
          }
        );

        mostrarMensagem(
          'Confirma se encontrámos a ocorrência correta.'
        );

        return;
      }

      // NÃO EXISTEM CANDIDATAS
      await guardarComunicacao(
        'ocorrencia',
        dados,
        cidadao,
        fotografia
      );

      formularioReporta.reset();

    } catch (erro) {
      mostrarMensagem(erro.message, 'erro');
    }
  });
});